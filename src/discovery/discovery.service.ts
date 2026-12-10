import {
  Injectable, Logger, NotFoundException, BadRequestException, ConflictException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { createHash } from 'crypto';
import { Vendor, VendorStatus } from '../entities/vendor.entity';
import { Offer } from '../entities/offer.entity';
import { OfferCandidate } from '../entities/offer-candidate.entity';
import { BusinessClaim } from '../entities/business-claim.entity';
import { User, UserRole } from '../entities/user.entity';
import { Category } from '../entities/category.entity';
import { PushService } from '../services/push.service';
import { isPrimaryInstance } from '../common/utils/cron-guard';
import { crawlSite, normaliseSite, sleep } from './crawler';
import { OfferExtractorService } from './offer-extractor.service';

/** A web offer with no stated end date stays up this long after it was last seen on the site. */
const WEB_OFFER_TTL_DAYS = 7;
/** Hard stop for the daily batch so a slow night can't run into the morning. */
const DAILY_BUDGET_MS = 50 * 60 * 1000;
const GAP_BETWEEN_SHOPS_MS = 3000;

export interface ListingInput {
  business_name?: string;
  category?: string;
  city?: string;
  address?: string;
  lat?: number | null;
  lng?: number | null;
  phone?: string | null;
  website?: string | null;
  description?: string | null;
  discovery_enabled?: boolean;
  hidden?: boolean;
}

export interface CandidateEdits {
  title?: string;
  description?: string | null;
  discount_percent?: number | null;
  original_price?: number | null;
  offer_price?: number | null;
  coupon_code?: string | null;
  valid_until?: string | null; // YYYY-MM-DD
}

@Injectable()
export class DiscoveryService {
  private readonly logger = new Logger(DiscoveryService.name);
  private batchRunning = false;

  constructor(
    @InjectRepository(Vendor) private readonly vendorRepo: Repository<Vendor>,
    @InjectRepository(Offer) private readonly offerRepo: Repository<Offer>,
    @InjectRepository(OfferCandidate) private readonly candidateRepo: Repository<OfferCandidate>,
    @InjectRepository(BusinessClaim) private readonly claimRepo: Repository<BusinessClaim>,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    @InjectRepository(Category) private readonly categoryRepo: Repository<Category>,
    private readonly dataSource: DataSource,
    private readonly extractor: OfferExtractorService,
    private readonly push: PushService,
  ) {}

  // ── Daily crawl ─────────────────────────────────────────────────────────

  // 6:30 AM IST, after the 3 AM template job and before the morning pushes.
  @Cron('30 6 * * *', { name: 'offer_discovery', timeZone: 'Asia/Kolkata' })
  async runDaily() {
    if (!isPrimaryInstance()) return;
    await this.expireStaleWebOffers();
    if (this.batchRunning) return;
    this.batchRunning = true;
    const started = Date.now();
    let shops = 0, found = 0;
    try {
      const vendors = await this.vendorRepo.find({
        where: { discovery_enabled: true, status: VendorStatus.APPROVED },
        select: ['id', 'business_name', 'website'],
        order: { discovery_last_run_at: { direction: 'ASC', nulls: 'FIRST' } },
      });
      for (const v of vendors) {
        if (!v.website) continue;
        if (Date.now() - started > DAILY_BUDGET_MS) {
          this.logger.warn(`Offer discovery: time budget reached after ${shops} shops`);
          break;
        }
        const r = await this.runForVendor(v.id).catch((e) => ({ newCandidates: 0, status: `error: ${e.message}` }));
        shops++;
        found += r.newCandidates;
        await sleep(GAP_BETWEEN_SHOPS_MS);
      }
      this.logger.log(`Offer discovery: ${shops} shops crawled, ${found} new offers waiting for review`);
    } finally {
      this.batchRunning = false;
    }
  }

  /** Crawl one vendor's site and queue any new offers. Safe to call any time. */
  async runForVendor(vendorId: number): Promise<{ newCandidates: number; refreshed: number; status: string }> {
    const vendor = await this.vendorRepo.findOne({ where: { id: vendorId } });
    if (!vendor) throw new NotFoundException('Listing not found');
    if (!vendor.website) {
      await this.vendorRepo.update(vendorId, { discovery_last_run_at: new Date(), discovery_last_status: 'no website set' });
      return { newCandidates: 0, refreshed: 0, status: 'no website set' };
    }

    const crawl = await crawlSite(vendor.website);
    let newCandidates = 0;
    let refreshed = 0;
    let status: string;

    if (crawl.problem && !crawl.pages.some((p) => p.snippets.length >= 20)) {
      status = crawl.problem;
    } else {
      const offers = await this.extractor.extract(vendor.business_name, crawl.pages);
      for (const o of offers) {
        const hash = createHash('sha256').update(`${vendorId}|${o.title.toLowerCase().replace(/\W+/g, ' ').trim()}`).digest('hex');
        const existing = await this.candidateRepo.findOne({ where: { vendor_id: vendorId, content_hash: hash } });
        if (existing) {
          // Seen before. If it was approved and is still on the site, keep
          // the live offer fresh (re-confirm + extend open-ended expiry).
          if (existing.status === 'approved' && existing.offer_id) {
            await this.refreshWebOffer(existing.offer_id, o.valid_until);
            refreshed++;
          }
          continue;
        }
        await this.candidateRepo.insert({
          vendor_id: vendorId,
          title: o.title,
          description: o.description,
          discount_percent: o.discount_percent,
          original_price: o.original_price,
          offer_price: o.offer_price,
          coupon_code: o.coupon_code,
          valid_until: o.valid_until,
          source_url: o.source_url,
          excerpt: o.excerpt,
          extracted_by: o.extracted_by,
          content_hash: hash,
          status: 'pending',
        });
        newCandidates++;
      }
      const via = offers[0]?.extracted_by === 'heuristic' ? ' (keyword fallback)' : '';
      status = `${crawl.pages.length} page(s) read, ${offers.length} offer(s) found${via}, ${newCandidates} new`;
    }

    await this.vendorRepo.update(vendorId, {
      discovery_last_run_at: new Date(),
      discovery_last_status: status.slice(0, 300),
    });
    return { newCandidates, refreshed, status };
  }

  private async refreshWebOffer(offerId: number, statedEnd: Date | null) {
    const offer = await this.offerRepo.findOne({ where: { id: offerId }, select: ['id', 'valid_until', 'is_active', 'source'] });
    if (!offer || offer.source !== 'web') return;
    const ttl = new Date(Date.now() + WEB_OFFER_TTL_DAYS * 86400000);
    const validUntil = statedEnd ?? (offer.valid_until && offer.valid_until > ttl ? offer.valid_until : ttl);
    await this.offerRepo.update(offerId, { source_checked_at: new Date(), valid_until: validUntil });
  }

  /** Web offers not re-seen on the site within the TTL quietly expire. */
  private async expireStaleWebOffers() {
    const cutoff = new Date(Date.now() - WEB_OFFER_TTL_DAYS * 86400000);
    const res = await this.offerRepo
      .createQueryBuilder()
      .update(Offer)
      .set({ is_active: false })
      .where("source = 'web' AND is_active = true AND source_checked_at < :cutoff", { cutoff })
      .execute();
    if (res.affected) this.logger.log(`Offer discovery: deactivated ${res.affected} web offer(s) not seen for ${WEB_OFFER_TTL_DAYS} days`);
  }

  // ── Review queue ────────────────────────────────────────────────────────

  async listCandidates(status = 'pending', page = 1, limit = 30) {
    const qb = this.candidateRepo
      .createQueryBuilder('c')
      .innerJoin(Vendor, 'v', 'v.id = c.vendor_id')
      .select([
        'c.id AS id', 'c.vendor_id AS vendor_id', 'c.title AS title', 'c.description AS description',
        'c.discount_percent AS discount_percent', 'c.original_price AS original_price',
        'c.offer_price AS offer_price', 'c.coupon_code AS coupon_code', 'c.valid_until AS valid_until',
        'c.source_url AS source_url', 'c.excerpt AS excerpt', 'c.extracted_by AS extracted_by',
        'c.status AS status', 'c.offer_id AS offer_id', 'c.created_at AS created_at',
        'v.business_name AS business_name', 'v.category AS vendor_category', 'v.is_claimed AS vendor_claimed',
      ])
      .where('c.status = :status', { status })
      .orderBy('c.created_at', 'DESC')
      .offset((page - 1) * limit)
      .limit(limit);
    const [rows, total] = await Promise.all([
      qb.getRawMany(),
      this.candidateRepo.count({ where: { status } }),
    ]);
    return { rows, total, page, limit };
  }

  async approveCandidate(id: number, adminId: number, edits: CandidateEdits) {
    const c = await this.candidateRepo.findOne({ where: { id } });
    if (!c) throw new NotFoundException('Candidate not found');
    if (c.status !== 'pending') throw new BadRequestException(`Already ${c.status}`);
    const vendor = await this.vendorRepo.findOne({ where: { id: c.vendor_id }, select: ['id', 'category'] });
    if (!vendor) throw new NotFoundException('Listing not found');

    const title = (edits.title ?? c.title).trim();
    if (title.length < 4) throw new BadRequestException('Title is too short');
    const ttl = new Date(Date.now() + WEB_OFFER_TTL_DAYS * 86400000);
    const validUntil = edits.valid_until
      ? new Date(`${edits.valid_until}T23:59:59+05:30`)
      : (c.valid_until ?? ttl);
    if (validUntil < new Date()) throw new BadRequestException('That offer has already ended');

    const categorySlug = vendor.category || 'general';
    const cat = await this.categoryRepo.findOne({ where: { slug: categorySlug }, select: ['id'] });

    const offer = await this.dataSource.transaction(async (m) => {
      const saved = await m.getRepository(Offer).save(m.getRepository(Offer).create({
        vendor_id: c.vendor_id,
        title,
        description: edits.description !== undefined ? edits.description : c.description,
        category: categorySlug,
        category_id: cat?.id ?? null,
        discount_percent: edits.discount_percent !== undefined ? edits.discount_percent : c.discount_percent,
        original_price: edits.original_price !== undefined ? edits.original_price : c.original_price,
        offer_price: edits.offer_price !== undefined ? edits.offer_price : c.offer_price,
        coupon_code: edits.coupon_code !== undefined ? edits.coupon_code : c.coupon_code,
        // "Get offer" opens the shop's own page instead of an in-store code.
        redeem_url: c.source_url,
        valid_until: validUntil,
        is_active: true,
        source: 'web',
        source_url: c.source_url,
        source_checked_at: new Date(),
      }));
      await m.getRepository(OfferCandidate).update(id, {
        status: 'approved', offer_id: saved.id, reviewed_by: adminId, reviewed_at: new Date(),
      });
      return saved;
    });
    return { offer_id: offer.id };
  }

  async rejectCandidate(id: number, adminId: number) {
    const c = await this.candidateRepo.findOne({ where: { id }, select: ['id', 'status'] });
    if (!c) throw new NotFoundException('Candidate not found');
    if (c.status !== 'pending') throw new BadRequestException(`Already ${c.status}`);
    await this.candidateRepo.update(id, { status: 'rejected', reviewed_by: adminId, reviewed_at: new Date() });
    return { rejected: true };
  }

  // ── Listings ────────────────────────────────────────────────────────────

  async listListings() {
    return this.vendorRepo
      .createQueryBuilder('v')
      .select([
        'v.id AS id', 'v.business_name AS business_name', 'v.category AS category', 'v.city AS city',
        'v.address AS address', 'v.website AS website', 'v.phone AS phone', 'v.lat AS lat', 'v.lng AS lng',
        'v.status AS status', 'v.is_claimed AS is_claimed', 'v.discovery_enabled AS discovery_enabled',
        'v.discovery_last_run_at AS discovery_last_run_at', 'v.discovery_last_status AS discovery_last_status',
        `(SELECT COUNT(*) FROM offer_candidates c WHERE c.vendor_id = v.id AND c.status = 'pending')::int AS pending_candidates`,
        `(SELECT COUNT(*) FROM offers o WHERE o.vendor_id = v.id AND o.source = 'web' AND o.is_active = true)::int AS live_web_offers`,
        `(SELECT COUNT(*) FROM business_claims b WHERE b.vendor_id = v.id AND b.status = 'pending')::int AS pending_claims`,
      ])
      .where('v.is_claimed = false OR v.discovery_enabled = true')
      .orderBy('v.business_name', 'ASC')
      .getRawMany();
  }

  async createListing(dto: ListingInput) {
    const name = dto.business_name?.trim();
    if (!name) throw new BadRequestException('Business name is required');
    const dupe = await this.vendorRepo
      .createQueryBuilder('v')
      .where('LOWER(v.business_name) = LOWER(:name) AND COALESCE(LOWER(v.address), \'\') = COALESCE(LOWER(:addr), \'\')', { name, addr: dto.address ?? null })
      .getOne();
    if (dupe) throw new ConflictException(`"${name}" already exists at that address (vendor #${dupe.id})`);
    const website = dto.website ? normaliseSite(dto.website)?.toString() ?? null : null;
    const saved = await this.vendorRepo.save(this.vendorRepo.create({
      user_id: null,
      business_name: name,
      category: dto.category || 'general',
      city: dto.city || 'Chennai',
      address: dto.address ?? null,
      lat: dto.lat ?? null,
      lng: dto.lng ?? null,
      phone: dto.phone ?? null,
      website,
      description: dto.description ?? null,
      status: VendorStatus.APPROVED,
      subscription_plan: 'starter',
      plan_expires_at: null,
      is_claimed: false,
      discovery_enabled: dto.discovery_enabled ?? !!website,
    }));
    return { id: saved.id };
  }

  async updateListing(id: number, dto: ListingInput) {
    const v = await this.vendorRepo.findOne({ where: { id }, select: ['id', 'is_claimed'] });
    if (!v) throw new NotFoundException('Listing not found');
    const patch: Partial<Vendor> = {};
    if (dto.website !== undefined) {
      patch.website = dto.website ? normaliseSite(dto.website)?.toString() ?? null : null;
      if (dto.website && !patch.website) throw new BadRequestException('Website must be a valid http(s) URL');
    }
    if (dto.discovery_enabled !== undefined) patch.discovery_enabled = dto.discovery_enabled;
    // Business details of a CLAIMED vendor belong to its owner.
    if (!v.is_claimed) {
      for (const k of ['business_name', 'category', 'city', 'address', 'lat', 'lng', 'phone', 'description'] as const) {
        if (dto[k] !== undefined) (patch as any)[k] = dto[k];
      }
      if (dto.hidden !== undefined) patch.status = dto.hidden ? VendorStatus.SUSPENDED : VendorStatus.APPROVED;
    }
    if (Object.keys(patch).length) await this.vendorRepo.update(id, patch);
    return { updated: true };
  }

  // ── Claims ──────────────────────────────────────────────────────────────

  async submitClaim(userId: number, vendorId: number, dto: { contact_name: string; phone: string; role: string; message?: string }) {
    const vendor = await this.vendorRepo.findOne({ where: { id: vendorId }, select: ['id', 'is_claimed', 'status', 'business_name'] });
    if (!vendor || vendor.status !== VendorStatus.APPROVED) throw new NotFoundException('Listing not found');
    if (vendor.is_claimed) throw new BadRequestException('This business is already managed by its owner on AdsLife.');
    const owns = await this.vendorRepo.findOne({ where: { user_id: userId }, select: ['id'] });
    if (owns) throw new BadRequestException('Your account already manages a business. Contact support to link another one.');
    const pending = await this.claimRepo.findOne({ where: { vendor_id: vendorId, user_id: userId, status: 'pending' }, select: ['id'] });
    if (pending) throw new ConflictException('You already have a pending claim for this business.');
    const saved = await this.claimRepo.save(this.claimRepo.create({
      vendor_id: vendorId,
      user_id: userId,
      contact_name: dto.contact_name.trim(),
      phone: dto.phone.trim(),
      role: dto.role,
      message: dto.message?.trim() || null,
      status: 'pending',
    }));
    return { claim_id: saved.id, status: 'pending' };
  }

  async myClaim(userId: number, vendorId: number) {
    const c = await this.claimRepo.findOne({
      where: { vendor_id: vendorId, user_id: userId },
      order: { created_at: 'DESC' },
      select: ['id', 'status', 'review_note', 'created_at'],
    });
    return c ?? null;
  }

  async listClaims(status = 'pending') {
    return this.claimRepo
      .createQueryBuilder('b')
      .innerJoin(Vendor, 'v', 'v.id = b.vendor_id')
      .innerJoin(User, 'u', 'u.id = b.user_id')
      .select([
        'b.id AS id', 'b.vendor_id AS vendor_id', 'b.user_id AS user_id', 'b.contact_name AS contact_name',
        'b.phone AS phone', 'b.role AS role', 'b.message AS message', 'b.status AS status',
        'b.review_note AS review_note', 'b.created_at AS created_at',
        'v.business_name AS business_name', 'v.address AS vendor_address', 'v.phone AS vendor_phone',
        'v.website AS vendor_website', 'u.name AS user_name', 'u.email AS user_email', 'u.phone AS user_phone',
      ])
      .where('b.status = :status', { status })
      .orderBy('b.created_at', 'DESC')
      .limit(100)
      .getRawMany();
  }

  async approveClaim(id: number, adminId: number, note?: string) {
    const claim = await this.claimRepo.findOne({ where: { id } });
    if (!claim) throw new NotFoundException('Claim not found');
    if (claim.status !== 'pending') throw new BadRequestException(`Already ${claim.status}`);

    let businessName = '';
    let otherClaimants: number[] = [];
    await this.dataSource.transaction(async (m) => {
      const vendor = await m.getRepository(Vendor).findOne({ where: { id: claim.vendor_id }, lock: { mode: 'pessimistic_write' } });
      if (!vendor) throw new NotFoundException('Listing not found');
      if (vendor.is_claimed || vendor.user_id) throw new BadRequestException('This listing has already been claimed.');
      const owns = await m.getRepository(Vendor).findOne({ where: { user_id: claim.user_id }, select: ['id'] });
      if (owns) throw new BadRequestException('This user already manages another business.');
      businessName = vendor.business_name;

      // Same welcome perk as a first-time vendor approval: 14 days of Pro.
      await m.getRepository(Vendor).update(vendor.id, {
        user_id: claim.user_id,
        is_claimed: true,
        discovery_enabled: false,
        phone: vendor.phone || claim.phone,
        subscription_plan: 'pro',
        plan_expires_at: new Date(Date.now() + 14 * 86400000),
      });
      // The owner now posts their own offers; web-found ones step aside.
      await m.getRepository(Offer).update({ vendor_id: vendor.id, source: 'web', is_active: true }, { is_active: false });
      await m.getRepository(User).update(claim.user_id, { role: UserRole.VENDOR });
      await m.getRepository(BusinessClaim).update(id, {
        status: 'approved', review_note: note || null, reviewed_by: adminId, reviewed_at: new Date(),
      });
      const others = await m.getRepository(BusinessClaim).find({
        where: { vendor_id: vendor.id, status: 'pending' }, select: ['id', 'user_id'],
      });
      otherClaimants = others.map((o) => o.user_id);
      if (others.length) {
        await m.getRepository(BusinessClaim).update({ id: In(others.map((o) => o.id)) }, {
          status: 'rejected', review_note: 'Another claim for this business was approved.', reviewed_by: adminId, reviewed_at: new Date(),
        });
      }
    });

    await this.push.send(claim.user_id, 'Your business is live on AdsLife 🎉',
      `You now manage ${businessName}. Post your first offer — and enjoy 14 days of Pro free.`,
      { type: 'business_claim_approved', route: '/vendor/dashboard' }).catch(() => undefined);
    for (const uid of otherClaimants) {
      await this.push.send(uid, 'Business claim update', `Your claim for ${businessName} was not approved.`,
        { type: 'business_claim_rejected' }).catch(() => undefined);
    }
    return { approved: true };
  }

  async rejectClaim(id: number, adminId: number, note?: string) {
    const claim = await this.claimRepo.findOne({ where: { id } });
    if (!claim) throw new NotFoundException('Claim not found');
    if (claim.status !== 'pending') throw new BadRequestException(`Already ${claim.status}`);
    await this.claimRepo.update(id, { status: 'rejected', review_note: note || null, reviewed_by: adminId, reviewed_at: new Date() });
    const v = await this.vendorRepo.findOne({ where: { id: claim.vendor_id }, select: ['business_name'] });
    await this.push.send(claim.user_id, 'Business claim update',
      `Your claim for ${v?.business_name ?? 'the business'} was not approved.${note ? ` ${note}` : ''}`,
      { type: 'business_claim_rejected' }).catch(() => undefined);
    return { rejected: true };
  }
}

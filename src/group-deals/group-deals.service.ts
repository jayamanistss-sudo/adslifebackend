import { Injectable, Logger, NotFoundException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { InjectDataSource } from '@nestjs/typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource, LessThan, Repository } from 'typeorm';
import { GroupDeal, GroupDealStatus } from '../entities/group-deal.entity';
import { GroupDealMember } from '../entities/group-deal-member.entity';
import { GroupDealOffer } from '../entities/group-deal-offer.entity';
import { Offer } from '../entities/offer.entity';
import { Vendor } from '../entities/vendor.entity';
import { MonitoringService } from '../monitoring/monitoring.service';
import { isPrimaryInstance } from '../common/utils/cron-guard';
import { CreateGroupDealDto } from './dto/create-group-deal.dto';
import { TelegramNotifierService } from '../telegram/telegram-notifier.service';
import { esc } from '../telegram/telegram-api.service';

@Injectable()
export class GroupDealsService {
  private readonly logger = new Logger(GroupDealsService.name);

  constructor(
    @InjectRepository(GroupDeal) private readonly groupDealRepo: Repository<GroupDeal>,
    @InjectRepository(GroupDealMember) private readonly memberRepo: Repository<GroupDealMember>,
    @InjectRepository(GroupDealOffer) private readonly dealOfferRepo: Repository<GroupDealOffer>,
    @InjectRepository(Offer) private readonly offerRepo: Repository<Offer>,
    @InjectRepository(Vendor) private readonly vendorRepo: Repository<Vendor>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly monitoring: MonitoringService,
    @Optional() private readonly telegram?: TelegramNotifierService,
  ) {}

  async create(userId: number, userRole: string, dto: CreateGroupDealDto) {
    let ownVendorId: number | null = null;
    if (userRole === 'admin') {
      const offer = await this.offerRepo.findOne({ where: { id: dto.offer_id }, select: ['id'] });
      if (!offer) throw new NotFoundException('Offer not found');
    } else {
      const vendor = await this.vendorRepo.findOne({ where: { user_id: userId }, select: ['id'] });
      if (!vendor) throw new ForbiddenException('Vendor profile not found');
      ownVendorId = vendor.id;
      const offer = await this.offerRepo.findOne({ where: { id: dto.offer_id, vendor_id: vendor.id }, select: ['id'] });
      if (!offer) throw new NotFoundException('Offer not found or does not belong to your vendor profile');
    }

    // Nothing enforced max_members >= min_members — a deal created with e.g.
    // min_members=10, max_members=5 fills up (join() caps at max_members)
    // and can never reach FULFILLED, silently stranding every member who
    // committed until the hourly expiry cron marks it EXPIRED.
    if (dto.max_members != null && dto.max_members < dto.min_members) {
      throw new BadRequestException('max_members must be greater than or equal to min_members');
    }

    // Cross-vendor bundling is opt-in only — each target offer's vendor
    // must have allow_bundle_partner = true, and must be active. Reject
    // with a clear error naming the offending offer id rather than
    // silently dropping it from the bundle.
    const bundleOfferIds = [...new Set(dto.bundle_offer_ids ?? [])].filter((id) => id !== dto.offer_id);
    if (bundleOfferIds.length) {
      const candidates = await this.offerRepo
        .createQueryBuilder('o')
        .innerJoin(Vendor, 'v', 'v.id = o.vendor_id')
        .select(['o.id AS id', 'v.allow_bundle_partner AS allow_bundle_partner', 'o.is_active AS is_active'])
        .where('o.id IN (:...ids)', { ids: bundleOfferIds })
        .getRawMany();
      const byId = new Map(candidates.map((c) => [+c.id, c]));
      for (const id of bundleOfferIds) {
        const c = byId.get(id);
        if (!c) throw new NotFoundException(`Bundle offer ${id} not found`);
        if (!c.is_active) throw new BadRequestException(`Bundle offer ${id} is not active`);
        if (!c.allow_bundle_partner) throw new BadRequestException(`Bundle offer ${id}'s vendor has not opted in to bundling`);
      }
    }

    const hours = dto.duration_hours ?? 24;
    const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);
    const deal = await this.groupDealRepo.save({
      offer_id: dto.offer_id,
      min_members: dto.min_members,
      max_members: dto.max_members ?? null,
      status: GroupDealStatus.ACTIVE,
      expires_at: expiresAt,
    });

    if (bundleOfferIds.length) {
      await this.dealOfferRepo.save(
        bundleOfferIds.map((offer_id) => ({ deal_id: deal.id, offer_id, added_by_vendor_id: ownVendorId ?? 0 })),
      );
    }

    return { id: deal.id, offer_id: dto.offer_id, min_members: dto.min_members, expires_in_hours: hours, bundle_offer_ids: bundleOfferIds };
  }

  // Vendor-auth search for offers eligible to be bundled into a deal: other
  // vendors' active offers where that vendor has opted in.
  async bundleCandidates(excludeVendorId: number, q: string) {
    const qb = this.offerRepo
      .createQueryBuilder('o')
      .innerJoin(Vendor, 'v', 'v.id = o.vendor_id')
      .select(['o.id AS id', 'o.title AS title', 'o.image_url AS image_url', 'o.discount_percent AS discount_percent', 'v.business_name AS business_name', 'v.id AS vendor_id'])
      .where('o.is_active = true')
      .andWhere("v.status = 'approved'")
      .andWhere('v.allow_bundle_partner = true')
      .andWhere('v.id != :excludeVendorId', { excludeVendorId })
      .orderBy('o.created_at', 'DESC')
      .limit(30);
    if (q) qb.andWhere('(o.title ILIKE :q OR v.business_name ILIKE :q)', { q: `%${q}%` });
    return qb.getRawMany();
  }

  // getActive()/status() previously returned min_members/current_members/status
  // while both mobile (group_deals_screen.dart) and web (GroupDeals.tsx,
  // GroupDealCard.tsx) parsed min_participants/current_participants/
  // deal_status/progress_percent/remaining/participants_preview/title/
  // vendor_id/vendor_logo — none of which the backend ever sent, so every
  // active deal rendered with zeroed/broken fields. This attaches the
  // fields both frontends actually read, additive alongside the original
  // names so nothing else reading the raw shape breaks.
  private attachDealComputedFields<T extends { min_members: string | number; current_members: string | number }>(
    rows: T[],
  ): (T & {
    min_participants: number; current_participants: number;
    deal_status: string; progress_percent: number; remaining: number;
  })[] {
    return rows.map((r) => {
      const min = +r.min_members || 0;
      const current = +r.current_members || 0;
      return {
        ...r,
        min_participants: min,
        current_participants: current,
        deal_status: current >= min && min > 0 ? 'activated' : 'pending',
        progress_percent: min > 0 ? Math.min(100, Math.round((current / min) * 100)) : 0,
        remaining: Math.max(0, min - current),
      };
    });
  }

  // Up to 5 earliest-joined participants per deal, for the avatar-stack
  // preview both frontends render. One query across all deal ids in the
  // current page rather than N+1 per-deal queries.
  private async attachParticipantsPreview<T extends { id: string | number }>(
    rows: T[],
  ): Promise<(T & { participants_preview: { id: number; name: string }[] })[]> {
    if (!rows.length) return rows.map((r) => ({ ...r, participants_preview: [] }));
    const dealIds = rows.map((r) => +r.id);
    const members = await this.dataSource
      .createQueryBuilder()
      .select(['gdm.deal_id AS deal_id', 'u.id AS id', 'u.name AS name'])
      .from('group_deal_members', 'gdm')
      .innerJoin('users', 'u', 'u.id = gdm.user_id')
      .where('gdm.deal_id IN (:...dealIds)', { dealIds })
      .orderBy('gdm.joined_at', 'ASC')
      .getRawMany();
    const byDeal = new Map<number, { id: number; name: string }[]>();
    for (const m of members) {
      const list = byDeal.get(+m.deal_id) ?? [];
      if (list.length < 5) list.push({ id: +m.id, name: m.name });
      byDeal.set(+m.deal_id, list);
    }
    return rows.map((r) => ({ ...r, participants_preview: byDeal.get(+r.id) ?? [] }));
  }

  // Additional bundle-partner offers attached to a deal beyond its anchor
  // offer, via group_deal_offers. Empty for deals with no bundle partners
  // (the common case) — the deal behaves exactly as a single-offer deal.
  private async attachBundledOffers<T extends { id: string | number }>(
    rows: T[],
  ): Promise<(T & { bundled_offers: { offer_id: number; title: string; image_url: string | null; business_name: string; vendor_id: number }[] })[]> {
    if (!rows.length) return rows.map((r) => ({ ...r, bundled_offers: [] }));
    const dealIds = rows.map((r) => +r.id);
    const bundled = await this.dataSource
      .createQueryBuilder()
      .select([
        'gdo.deal_id AS deal_id', 'o.id AS offer_id', 'o.title AS title',
        'o.image_url AS image_url', 'v.business_name AS business_name', 'v.id AS vendor_id',
      ])
      .from('group_deal_offers', 'gdo')
      .innerJoin('offers', 'o', 'o.id = gdo.offer_id')
      .innerJoin('vendors', 'v', 'v.id = o.vendor_id')
      .where('gdo.deal_id IN (:...dealIds)', { dealIds })
      .getRawMany();
    const byDeal = new Map<number, typeof bundled>();
    for (const b of bundled) {
      const list = byDeal.get(+b.deal_id) ?? [];
      list.push(b);
      byDeal.set(+b.deal_id, list);
    }
    return rows.map((r) => ({
      ...r,
      bundled_offers: (byDeal.get(+r.id) ?? []).map((b) => ({
        offer_id: +b.offer_id, title: b.title, image_url: b.image_url,
        business_name: b.business_name, vendor_id: +b.vendor_id,
      })),
    }));
  }

  async getActive(_lat: number, _lng: number) {
    const rows = await this.groupDealRepo
      .createQueryBuilder('gd')
      .innerJoin(Offer, 'o', 'o.id = gd.offer_id')
      .innerJoin(Vendor, 'v', 'v.id = o.vendor_id')
      .select([
        'gd.*',
        'o.title AS title',
        'o.title AS offer_title',
        'o.vendor_id AS vendor_id',
        'o.image_url AS image_url',
        'o.discount_percent AS discount_percent',
        'v.business_name AS business_name',
        'v.logo_url AS vendor_logo',
        'v.city AS vendor_city',
        '(SELECT COUNT(*) FROM group_deal_members gdm WHERE gdm.deal_id = gd.id) AS current_members',
      ])
      .where("gd.status = 'active'")
      .andWhere('gd.expires_at > NOW()')
      .orderBy('gd.created_at', 'DESC')
      .getRawMany();
    const withPreview = await this.attachParticipantsPreview(this.attachDealComputedFields(rows));
    return this.attachBundledOffers(withPreview);
  }

  async join(userId: number, dealId: number) {
    const deal = await this.groupDealRepo.findOne({
      where: { id: dealId, status: GroupDealStatus.ACTIVE },
    });
    if (!deal || deal.expires_at < new Date()) throw new NotFoundException('Group deal not found or expired');

    const currentMembers = await this.dataSource.transaction(async (manager) => {
      // Row-lock the group deal to prevent concurrent over-subscription
      const lockedDeal = await manager
        .getRepository(GroupDeal)
        .createQueryBuilder('gd')
        .setLock('pessimistic_write')
        .where('gd.id = :id', { id: dealId })
        .getOne();
      if (lockedDeal?.status !== GroupDealStatus.ACTIVE || lockedDeal.expires_at < new Date()) {
        throw new NotFoundException('Group deal not found or expired');
      }

      const memberRepo = manager.getRepository(GroupDealMember);
      const existing = await memberRepo.findOne({ where: { deal_id: dealId, user_id: userId } });
      if (existing) throw new BadRequestException('Already joined this deal');

      if (lockedDeal.max_members != null) {
        const cnt = await memberRepo.count({ where: { deal_id: dealId } });
        if (cnt >= lockedDeal.max_members) throw new BadRequestException('Group deal is full');
      }

      await memberRepo.save({ deal_id: dealId, user_id: userId });

      const cnt = await memberRepo.count({ where: { deal_id: dealId } });
      if (cnt >= lockedDeal.min_members) {
        await manager.getRepository(GroupDeal).update(dealId, { status: GroupDealStatus.FULFILLED });
      }
      return cnt;
    });

    const fulfilled = currentMembers >= deal.min_members;
    this.notifyOwnerOfJoin(deal.offer_id, currentMembers, deal.min_members)
      .catch((e) => this.logger.warn(`Group deal join alert failed: ${e?.message ?? e}`));
    return {
      joined: true,
      current_members: currentMembers,
      min_members: deal.min_members,
      fulfilled,
      // Both frontends' join handlers read these two on the response, not
      // the original field names above.
      deal_activated: fulfilled,
      remaining: Math.max(0, deal.min_members - currentMembers),
    };
  }

  /** Tells the shop owner on Telegram (if connected) that someone joined. */
  private async notifyOwnerOfJoin(offerId: number, members: number, minMembers: number) {
    if (!this.telegram) return;
    const offer = await this.offerRepo.findOne({ where: { id: offerId }, select: ['id', 'title', 'vendor_id'] });
    if (!offer) return;
    const html = members >= minMembers
      ? `🎉 <b>Group deal complete!</b>\n${esc(offer.title)} — ${members} people joined. Get ready for them.`
      : `👥 <b>Someone joined your group deal</b>\n${esc(offer.title)} — ${members} of ${minMembers} joined.`;
    await this.telegram.notifyVendor(offer.vendor_id, html);
  }

  async status(dealId: number) {
    const deal = await this.groupDealRepo
      .createQueryBuilder('gd')
      .innerJoin(Offer, 'o', 'o.id = gd.offer_id')
      .innerJoin(Vendor, 'v', 'v.id = o.vendor_id')
      .select([
        'gd.*',
        'o.title AS title',
        'o.title AS offer_title',
        'o.vendor_id AS vendor_id',
        'o.image_url AS image_url',
        'o.discount_percent AS discount_percent',
        'v.business_name AS business_name',
        'v.logo_url AS vendor_logo',
        'v.city AS vendor_city',
        '(SELECT COUNT(*) FROM group_deal_members gdm WHERE gdm.deal_id = gd.id) AS current_members',
      ])
      .where('gd.id = :id', { id: dealId })
      .getRawOne();
    if (!deal) throw new NotFoundException('Deal not found');
    const [withComputed] = this.attachDealComputedFields([deal]);
    const [withPreview] = await this.attachParticipantsPreview([withComputed]);
    const [withBundled] = await this.attachBundledOffers([withPreview]);
    return withBundled;
  }

  // No admin-facing list/cancel existed at all — a feature with real
  // multi-user commitment and redemption stakes had no admin fallback.
  async adminList(status = '', page = 1, limit = 30) {
    const offset = (Math.max(page, 1) - 1) * limit;
    const qb = this.groupDealRepo
      .createQueryBuilder('gd')
      .innerJoin(Offer, 'o', 'o.id = gd.offer_id')
      .innerJoin(Vendor, 'v', 'v.id = o.vendor_id')
      .select([
        'gd.*',
        'o.title AS offer_title',
        'v.business_name AS business_name',
        '(SELECT COUNT(*) FROM group_deal_members gdm WHERE gdm.deal_id = gd.id) AS current_members',
      ]);
    if (status) qb.where('gd.status = :status', { status });

    const total = await qb.getCount();
    const deals = await qb
      .orderBy('gd.created_at', 'DESC')
      .offset(offset)
      .limit(limit)
      .getRawMany();
    return { deals, total };
  }

  async adminCancel(dealId: number, adminId: number, note?: string) {
    const deal = await this.groupDealRepo.findOne({ where: { id: dealId } });
    if (!deal) throw new NotFoundException('Deal not found');
    if (deal.status !== GroupDealStatus.ACTIVE) {
      throw new BadRequestException('Only an active deal can be cancelled');
    }
    await this.groupDealRepo.update(dealId, { status: GroupDealStatus.CANCELLED });
    setImmediate(() => this.monitoring.logActivity({
      userId: adminId, role: 'admin', action: 'admin_group_deal_cancel',
      entityType: 'group_deal', entityId: dealId,
      description: `Admin cancelled group deal #${dealId}${note ? `: ${note}` : ''}`,
    }).catch(() => {}));
    return { cancelled: true };
  }

  // GroupDealStatus.EXPIRED was defined but nothing ever wrote it — an
  // unfulfilled deal just sat ACTIVE forever after its window passed.
  @Cron(CronExpression.EVERY_HOUR)
  async expireStaleDeals(): Promise<void> {
    if (!isPrimaryInstance()) return;
    const result = await this.groupDealRepo.update(
      { status: GroupDealStatus.ACTIVE, expires_at: LessThan(new Date()) },
      { status: GroupDealStatus.EXPIRED },
    );
    if (result.affected) this.logger.log(`Marked ${result.affected} stale group deal(s) as expired`);
  }
}

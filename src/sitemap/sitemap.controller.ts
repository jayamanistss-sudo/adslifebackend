import { Controller, Get, Header } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Offer } from '../entities/offer.entity';
import { Vendor, VendorStatus } from '../entities/vendor.entity';
import { Public } from '../common/decorators/public.decorator';

const STATIC_URLS: { loc: string; changefreq: string; priority: string }[] = [
  { loc: 'https://adslife.in/', changefreq: 'daily', priority: '1.0' },
  { loc: 'https://adslife.in/feed', changefreq: 'hourly', priority: '0.9' },
  { loc: 'https://adslife.in/leaderboard', changefreq: 'daily', priority: '0.7' },
  { loc: 'https://adslife.in/login', changefreq: 'monthly', priority: '0.5' },
  { loc: 'https://adslife.in/register', changefreq: 'monthly', priority: '0.5' },
];

function urlTag(loc: string, changefreq: string, priority: string, lastmod?: Date): string {
  const lastmodTag = lastmod ? `\n    <lastmod>${lastmod.toISOString().slice(0, 10)}</lastmod>` : '';
  return `  <url>\n    <loc>${loc}</loc>${lastmodTag}\n    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
}

// Offer/vendor pages are created and expire constantly, so a hand-maintained
// static sitemap goes stale within days — this generates it live from the
// same is_active/approved gates the public feed already uses, so search
// engines are never pointed at an offer/shop page real visitors can't see.
@Controller()
export class SitemapController {
  constructor(
    @InjectRepository(Offer) private readonly offerRepo: Repository<Offer>,
    @InjectRepository(Vendor) private readonly vendorRepo: Repository<Vendor>,
  ) {}

  @Public()
  @Get('sitemap.xml')
  @Header('Content-Type', 'application/xml')
  async sitemap(): Promise<string> {
    const [offers, vendors] = await Promise.all([
      // Unclaimed listings and web-found offers stay out of the sitemap:
      // those pages describe businesses that haven't joined AdsLife.
      this.offerRepo.find({ where: { is_active: true, source: 'vendor' }, select: ['id', 'updated_at'] }),
      this.vendorRepo.find({ where: { status: VendorStatus.APPROVED, is_claimed: true }, select: ['id', 'updated_at'] }),
    ]);

    const urls = [
      ...STATIC_URLS.map((u) => urlTag(u.loc, u.changefreq, u.priority)),
      ...offers.map((o) => urlTag(`https://adslife.in/offer/${o.id}`, 'weekly', '0.8', o.updated_at)),
      ...vendors.map((v) => urlTag(`https://adslife.in/shop/${v.id}`, 'weekly', '0.6', v.updated_at)),
    ];

    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
  }
}

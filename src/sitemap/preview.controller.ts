import { Controller, Get, Header, Param, ParseIntPipe } from '@nestjs/common';
import { Public } from '../common/decorators/public.decorator';
import { OffersService } from '../offers/offers.service';
import { VendorService } from '../vendor/vendor.service';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Social-share crawlers (WhatsApp/Facebook/Twitter/…) fetch raw HTML and
// never execute JS, so the client-side tags useSeoMeta sets are invisible to
// them — every shared offer/shop link would otherwise unfurl with the same
// generic site-wide card. Nginx routes just these bot user-agents here (see
// sites-enabled config); everyone else still gets the normal SPA. This page
// itself is throwaway — its only job is the <meta> tags in the response;
// the redirect below is a safety net in case a real browser ever lands here.
function previewPage(opts: { title: string; description: string; image?: string | null; url: string }): string {
  const { title, description, image, url } = opts;
  const t = escapeHtml(title);
  const d = escapeHtml(description);
  const img = image || 'https://adslife.in/adslife-og.png';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>${t}</title>
<meta name="description" content="${d}" />
<link rel="canonical" href="${url}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="AdsLife" />
<meta property="og:title" content="${t}" />
<meta property="og:description" content="${d}" />
<meta property="og:image" content="${escapeHtml(img)}" />
<meta property="og:url" content="${url}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${t}" />
<meta name="twitter:description" content="${d}" />
<meta name="twitter:image" content="${escapeHtml(img)}" />
<meta http-equiv="refresh" content="0; url=${url}" />
</head>
<body>
<p>Redirecting to <a href="${url}">${t}</a>…</p>
</body>
</html>`;
}

@Controller('preview')
export class PreviewController {
  constructor(
    private readonly offersService: OffersService,
    private readonly vendorService: VendorService,
  ) {}

  @Public()
  @Get('offer/:id')
  @Header('Content-Type', 'text/html')
  async offerPreview(@Param('id', ParseIntPipe) id: number): Promise<string> {
    const url = `https://adslife.in/offer/${id}`;
    try {
      const offer = await this.offersService.detail(id);
      // The offer's own title often already embeds the discount ("... – 20% Off"),
      // so re-appending discountPercent unconditionally produces "20% Off — 20% Off".
      const discountSuffix = /%/.test(offer.title) ? '' : ` — ${offer.discountPercent}% Off`;
      const title = `${offer.title}${discountSuffix} at ${offer.businessName ?? 'AdsLife'} | AdsLife`;
      const description = offer.description
        ? String(offer.description).slice(0, 160)
        : `Get ${discountSuffix ? `${offer.discountPercent}% off ` : ''}${offer.title} at ${offer.businessName ?? 'this vendor'}. Redeem this deal now on AdsLife.`;
      return previewPage({ title, description, image: offer.imageUrl, url });
    } catch {
      return previewPage({
        title: 'AdsLife - Discover Local Offers & Deals',
        description: "Find exclusive deals from local vendors, earn coins, and win rewards on AdsLife.",
        url,
      });
    }
  }

  @Public()
  @Get('shop/:id')
  @Header('Content-Type', 'text/html')
  async shopPreview(@Param('id', ParseIntPipe) id: number): Promise<string> {
    const url = `https://adslife.in/shop/${id}`;
    try {
      const vendor = await this.vendorService.getProfile(id);
      const title = `${vendor.business_name} — ${vendor.category ?? 'Local Deals'}${vendor.city ? ` in ${vendor.city}` : ''} | AdsLife`;
      const description = vendor.description
        ? String(vendor.description).slice(0, 160)
        : `Discover offers and deals from ${vendor.business_name}${vendor.city ? ` in ${vendor.city}` : ''} on AdsLife.`;
      return previewPage({ title, description, image: vendor.logo_url, url });
    } catch {
      return previewPage({
        title: 'AdsLife - Discover Local Offers & Deals',
        description: "Find exclusive deals from local vendors, earn coins, and win rewards on AdsLife.",
        url,
      });
    }
  }
}

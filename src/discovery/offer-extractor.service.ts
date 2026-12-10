import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { CrawledPage, looksLikeOffer } from './crawler';

export interface ExtractedOffer {
  title: string;
  description: string | null;
  discount_percent: number | null;
  original_price: number | null;
  offer_price: number | null;
  coupon_code: string | null;
  valid_until: Date | null;
  source_url: string;
  excerpt: string | null;
  extracted_by: 'gemini' | 'heuristic';
}

const MAX_OFFERS = 5;

/**
 * Turns crawled page text into structured offers.
 *
 * Primary: Gemini (free tier, same key + model already used for notification
 * templates and AI offer drafts). Fallback when no key / quota / error: a
 * keyword heuristic that keeps the clearest promo lines. Either way every
 * result goes to an admin review queue — nothing here publishes directly.
 */
/**
 * Free-tier models, tried in order. 2.5 Flash "thinks" by default (~10x
 * slower, not needed here), so it gets a zero thinking budget; the -latest
 * alias rejects that setting with a 400, so it's per model.
 */
const GEMINI_MODELS: { name: string; noThinking?: boolean }[] = [
  { name: 'gemini-2.5-flash-lite' },
  { name: 'gemini-flash-lite-latest' },
  { name: 'gemini-2.5-flash', noThinking: true },
];

@Injectable()
export class OfferExtractorService {
  private readonly logger = new Logger(OfferExtractorService.name);

  constructor(private readonly config: ConfigService) {}

  async extract(shopName: string, pages: CrawledPage[]): Promise<ExtractedOffer[]> {
    const usable = pages.filter((p) => p.snippets.length >= 20);
    if (!usable.length) return [];

    const apiKey = this.config.get<string>('gemini.apiKey');
    if (apiKey) {
      try {
        return this.clean(await this.viaGemini(apiKey, shopName, usable), usable, 'gemini');
      } catch (e: any) {
        const detail = e.response?.data?.error?.message ?? e.message;
        this.logger.warn(`Gemini extraction failed for "${shopName}", using keyword fallback: ${detail}`);
      }
    }
    return this.viaHeuristic(usable);
  }

  private async viaGemini(apiKey: string, shopName: string, pages: CrawledPage[]): Promise<any[]> {
    const today = new Date().toISOString().slice(0, 10);
    const pageBlock = pages
      .map((p, i) => `### PAGE ${i + 1}\nURL: ${p.url}\nTITLE: ${p.title}\n${p.snippets}`)
      .join('\n\n')
      .slice(0, 12000);

    const prompt = `You extract shop promotions for "AdsLife", a local deals app in Chennai, India.
Shop: "${shopName}". Today: ${today}.

Below are text snippets from the shop's OWN website. List the concrete, currently running promotions this shop offers to customers.

Rules:
- Only real promotions: a discount, price cut, cashback, combo, free item/service, coupon, or a named sale with a benefit.
- Skip generic marketing ("best prices", "quality products"), loyalty/membership boilerplate without a specific benefit, job posts, and anything for a different business.
- Skip offers that have clearly ended (end date before ${today}).
- Skip seasonal sales whose season has clearly passed as of ${today} (e.g. a Diwali, Pongal or summer sale outside that period), unless the text shows it is still running.
- Skip price cuts on a single product ("Save Rs 1,970", "₹716 ₹516"): only shop-wide or category-wide promotions.
- Skip offers only for international orders, and pages that look like tests or placeholders.
- Skip offers explicitly limited to a city other than Chennai / Tamil Nadu. All-India or online offers are fine.
- Do NOT invent numbers or dates. Use null when the text doesn't say.
- At most ${MAX_OFFERS} offers. Title: short, plain English, max 80 chars, include the benefit (e.g. "Flat 20% off on silk sarees").
- source_url must be one of the page URLs given.

Respond with ONLY a JSON array (no markdown). Each item:
{"title": string, "description": string|null, "discount_percent": number|null, "original_price": number|null, "offer_price": number|null, "coupon_code": string|null, "valid_until": "YYYY-MM-DD"|null, "source_url": string, "evidence": "short exact quote from the snippet"}
Return [] if there are no promotions.

${pageBlock}`;

    // Free-tier models get "503 high demand" for minutes at a time, so try
    // the next free model on overload/rate-limit/retired/timeout instead of
    // dropping straight to the much noisier keyword fallback.
    let lastErr: unknown;
    for (const model of GEMINI_MODELS) {
      try {
        const res = await axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/${model.name}:generateContent`,
          {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.2,
              responseMimeType: 'application/json',
              ...(model.noThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
            },
          },
          { timeout: 30000, headers: { 'x-goog-api-key': apiKey } },
        );
        const text = res.data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) return [];
        const parsed = JSON.parse(text);
        return Array.isArray(parsed) ? parsed : [];
      } catch (e: any) {
        lastErr = e;
        const status = e.response?.status;
        // 400 too: model aliases move to newer models that may reject a
        // setting the older one accepted. Auth errors (401/403) stop here.
        const retryable = !status || [400, 404, 429].includes(status) || status >= 500;
        if (!retryable) throw e;
        this.logger.warn(`Gemini ${model.name} unavailable (${status ?? e.code ?? e.message}), trying next model`);
      }
    }
    throw lastErr;
  }

  private clean(items: any[], pages: CrawledPage[], by: 'gemini'): ExtractedOffer[] {
    const urls = new Set(pages.map((p) => p.url));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const num = (v: any, max: number) => {
      const n = typeof v === 'string' ? parseFloat(v.replace(/[^\d.]/g, '')) : v;
      return typeof n === 'number' && isFinite(n) && n > 0 && n <= max ? n : null;
    };
    const out: ExtractedOffer[] = [];
    for (const it of items) {
      const title = typeof it?.title === 'string' ? it.title.trim().slice(0, 120) : '';
      if (title.length < 8) continue;
      let validUntil: Date | null = null;
      if (typeof it.valid_until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(it.valid_until)) {
        validUntil = new Date(`${it.valid_until}T23:59:59+05:30`);
        if (isNaN(validUntil.getTime())) validUntil = null;
        else if (validUntil < today) continue; // already over
      }
      out.push({
        title,
        description: typeof it.description === 'string' && it.description.trim() ? it.description.trim().slice(0, 1000) : null,
        discount_percent: num(it.discount_percent, 95),
        original_price: num(it.original_price, 10_000_000),
        offer_price: num(it.offer_price, 10_000_000),
        coupon_code: typeof it.coupon_code === 'string' && it.coupon_code.trim() ? it.coupon_code.trim().slice(0, 100) : null,
        valid_until: validUntil,
        source_url: urls.has(it.source_url) ? it.source_url : pages[0].url,
        excerpt: typeof it.evidence === 'string' ? it.evidence.slice(0, 500) : null,
        extracted_by: by,
      });
      if (out.length >= MAX_OFFERS) break;
    }
    return out;
  }

  /** Keyword fallback: the clearest promo lines, one candidate each. */
  private viaHeuristic(pages: CrawledPage[]): ExtractedOffer[] {
    const out: ExtractedOffer[] = [];
    const seen = new Set<string>();
    for (const p of pages) {
      for (const line of p.snippets.split('\n')) {
        const l = line.trim();
        if (l.length < 12 || l.length > 160 || !looksLikeOffer(l)) continue;
        const key = l.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const pct = l.match(/(\d{1,2})\s?%/);
        out.push({
          title: l.slice(0, 120),
          description: null,
          discount_percent: pct ? Math.min(95, +pct[1]) : null,
          original_price: null,
          offer_price: null,
          coupon_code: null,
          valid_until: null,
          source_url: p.url,
          excerpt: l,
          extracted_by: 'heuristic',
        });
        if (out.length >= 3) return out;
      }
    }
    return out;
  }
}

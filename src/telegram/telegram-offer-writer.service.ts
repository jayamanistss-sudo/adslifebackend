import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import axios from 'axios';
import { geminiJson, GeminiPart } from '../common/utils/gemini';
import { uploadBufferToCloudinary } from '../upload/cloudinary';
import { TelegramOfferDraftData } from '../entities/telegram-offer-draft.entity';
import { addDays, isYmd, todayIst, weekdayIst } from './telegram-dates';

/** How long an offer runs when the owner doesn't say. */
export const DEFAULT_OFFER_DAYS = 7;

export interface WriteInput {
  shopName: string;
  shopCategory: string | null;
  /** Everything the owner has said for this offer so far. */
  text: string;
  /** The owner's photo, if any (helps read prices/discounts printed on it). */
  imageB64?: string | null;
  /** When correcting: the current draft and the bot's last question. */
  previous?: TelegramOfferDraftData | null;
  asked?: string | null;
  reply?: string | null;
}

export interface WriteResult {
  isOffer: boolean;
  data: TelegramOfferDraftData;
}

/** What still has to be filled in before an offer can go live (same rules as the web form). */
export type MissingField = 'image' | 'prices';

const num = (v: any): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[₹,\s]/g, ''));
  return Number.isFinite(n) && n >= 0 ? n : null;
};

@Injectable()
export class TelegramOfferWriterService {
  private readonly logger = new Logger(TelegramOfferWriterService.name);
  private categoryCache: { at: number; list: { slug: string; name: string }[] } | null = null;

  constructor(
    private readonly config: ConfigService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async categories(): Promise<{ slug: string; name: string }[]> {
    if (this.categoryCache && Date.now() - this.categoryCache.at < 10 * 60 * 1000) return this.categoryCache.list;
    const list = await this.dataSource.query(
      'SELECT slug, name FROM categories WHERE is_active = true ORDER BY sort_order NULLS LAST, name',
    );
    this.categoryCache = { at: Date.now(), list };
    return list;
  }

  /** Turns the owner's words (and photo) into an offer draft. */
  async write(input: WriteInput): Promise<WriteResult> {
    const cats = await this.categories();
    const apiKey = this.config.get<string>('gemini.apiKey');
    let raw: any = null;
    let by: 'ai' | 'simple' = 'simple';
    if (apiKey) {
      try {
        raw = await geminiJson(apiKey, this.prompt(input, cats), { temperature: 0.2, timeoutMs: 25000 });
        if (Array.isArray(raw)) raw = raw[0];
        by = 'ai';
      } catch (e: any) {
        this.logger.warn(`AI offer writing failed, using simple draft: ${e.response?.data?.error?.message ?? e.message}`);
      }
    }
    if (!raw || typeof raw !== 'object') raw = this.simpleParse(input);
    return this.normalise(raw, input, cats, by);
  }

  private prompt(input: WriteInput, cats: { slug: string; name: string }[]): GeminiPart[] {
    const today = todayIst();
    const catList = cats.map((c) => `${c.slug} (${c.name})`).join(', ');
    const correcting = input.previous
      ? `

This is a CORRECTION. Current draft:
${JSON.stringify(input.previous)}
${input.asked ? `The bot asked the owner: "${input.asked}"\n` : ''}The owner replied: """${input.reply ?? ''}"""
Update the current draft using the reply. Keep every other field as it is unless the reply changes it. A bare number answers the bot's question.`
      : '';

    const text = `You turn a shop owner's quick chat message into an offer for AdsLife, a local deals app in Chennai, India.
Shop: "${input.shopName}"${input.shopCategory ? ` (category: ${input.shopCategory})` : ''}.
Today is ${today}, ${weekdayIst()} (India time).
The owner may write in English, Tamil or Tanglish. A photo may be attached: use it only to understand the product and to read a price or discount printed on it.

Rules:
- Use ONLY facts the owner gave (message or photo). Never invent a price, discount, coupon or date — use null when not given.
- Prices are in Indian rupees, plain numbers (no symbols).
- valid_until: turn phrases like "till Sunday", "this week only", "3 days", "till Pongal", "month end" into a date (YYYY-MM-DD) on or after today. null if no end is mentioned.
- title: English, max 70 characters, specific, includes the benefit (e.g. "Flat 20% off on all cotton shirts").
- description: 1-2 short, friendly English sentences for customers about the product and the deal. Do NOT repeat the prices or the discount number (they are shown separately). At most one emoji. No hashtags.
- "Buy X get Y free": price the bundle — original_price = unit price × (X+Y), offer_price = unit price × X (e.g. buy 1 get 1 free at ₹250 each → 500 and 250).
- category: the single best slug from: ${catList}.
- image_prompt: a short photographic description of the product for an ad image (no text, no logos).
- is_offer: false only if the message clearly isn't about a deal, discount, price or product (e.g. "hi", a question).

Respond with ONLY one JSON object:
{"is_offer": boolean, "title": string|null, "description": string|null, "category": string|null, "discount_percent": number|null, "original_price": number|null, "offer_price": number|null, "valid_until": "YYYY-MM-DD"|null, "coupon_code": string|null, "image_prompt": string|null}

Owner's message:
"""${input.text}"""${correcting}`;

    const parts: GeminiPart[] = [{ text }];
    if (input.imageB64) parts.push({ inline_data: { mime_type: 'image/jpeg', data: input.imageB64 } });
    return parts;
  }

  /** Keyword fallback when the AI is unavailable. */
  private simpleParse(input: WriteInput): any {
    const prev = input.previous;
    const text = input.previous ? `${input.text}\n${input.reply ?? ''}` : input.text;
    const firstLine = text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
    const pct = text.match(/(\d{1,2}(?:\.\d+)?)\s*%/);
    const rupees = [...text.matchAll(/(?:₹|rs\.?|inr)\s*(\d[\d,]*)/gi)].map((m) => Number(m[1].replaceAll(',', '')));
    // A bare number reply to "what's the usual price?" is the original price.
    const bare = input.reply?.trim().match(/^₹?\s*(\d[\d,]*)$/);
    return {
      is_offer: !!prev || /%|₹|\brs\b|\boff\b|offer|free|discount|sale|combo|deal|price/i.test(text),
      title: prev?.title ?? firstLine.slice(0, 70),
      description: prev?.description ?? (text.length > firstLine.length ? text.slice(0, 300) : null),
      category: prev?.category ?? null,
      discount_percent: pct ? Number(pct[1]) : prev?.discount_percent ?? null,
      original_price: bare ? Number(bare[1].replaceAll(',', '')) : rupees.length ? Math.max(...rupees) : prev?.original_price ?? null,
      offer_price: rupees.length > 1 ? Math.min(...rupees) : prev?.offer_price ?? null,
      valid_until: prev && !prev.valid_until_defaulted ? prev.valid_until : null,
      coupon_code: prev?.coupon_code ?? null,
      image_prompt: null,
    };
  }

  /** The model sometimes answers with the category's name ("Food & Dining") instead of its slug. */
  private matchCategory(value: unknown, cats: { slug: string; name: string }[]): string | null {
    const v = String(value ?? '').trim().toLowerCase();
    if (!v) return null;
    const flat = (x: string) => x.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
    return cats.find((c) => c.slug === v)?.slug
      ?? cats.find((c) => c.name.toLowerCase() === v)?.slug
      ?? cats.find((c) => flat(c.slug) === flat(v) || flat(c.name) === flat(v))?.slug
      ?? null;
  }

  private normalise(raw: any, input: WriteInput, cats: { slug: string; name: string }[], by: 'ai' | 'simple'): WriteResult {
    const today = todayIst();
    const slugs = new Set(cats.map((c) => c.slug));
    const category = this.matchCategory(raw.category, cats)
      ?? input.previous?.category
      ?? (input.shopCategory && slugs.has(input.shopCategory) ? input.shopCategory : slugs.has('general') ? 'general' : cats[0]?.slug ?? 'general');

    // Prices: trust the owner's numbers, do the arithmetic here rather than
    // relying on the model's maths.
    let original = num(raw.original_price);
    let offer = num(raw.offer_price);
    let discount = num(raw.discount_percent);
    if (discount !== null && discount > 100) discount = null;
    if (original !== null && offer !== null && offer > original) [original, offer] = [offer, original];
    if (original !== null && offer !== null && original > 0) {
      discount = Math.round(((original - offer) / original) * 100);
    } else if (original !== null && discount !== null) {
      offer = Math.round(original * (1 - discount / 100));
    } else if (offer !== null && discount !== null && discount < 100) {
      original = Math.round(offer / (1 - discount / 100));
    }

    let validUntil: string;
    let defaulted = false;
    if (isYmd(raw.valid_until) && raw.valid_until >= today) {
      validUntil = raw.valid_until;
    } else if (input.previous && !input.previous.valid_until_defaulted && input.previous.valid_until >= today) {
      validUntil = input.previous.valid_until;
    } else {
      validUntil = addDays(today, DEFAULT_OFFER_DAYS);
      defaulted = true;
    }

    const title = String(raw.title ?? input.previous?.title ?? '').trim().slice(0, 80);
    const description = String(raw.description ?? input.previous?.description ?? '').trim().slice(0, 600) || null;
    const coupon = String(raw.coupon_code ?? '').trim().toUpperCase().replace(/\s+/g, '').slice(0, 20) || null;

    return {
      isOffer: raw.is_offer !== false || !!input.previous,
      data: {
        title,
        description,
        category,
        discount_percent: discount,
        original_price: original,
        offer_price: offer,
        valid_until: validUntil,
        valid_until_defaulted: defaulted,
        coupon_code: coupon,
        written_by: by,
        image_prompt: typeof raw.image_prompt === 'string' && raw.image_prompt.trim()
          ? raw.image_prompt.trim().slice(0, 400)
          : input.previous?.image_prompt ?? null,
      },
    };
  }

  /** Fields the web form requires that this draft still lacks. */
  missing(data: TelegramOfferDraftData, imageUrl: string | null): MissingField[] {
    const out: MissingField[] = [];
    if (!imageUrl) out.push('image');
    if (data.original_price === null || data.original_price <= 0 || data.offer_price === null || data.discount_percent === null) {
      out.push('prices');
    }
    return out;
  }

  /** Stores the owner's photo on Cloudinary (same folder as web uploads). */
  async storePhoto(buffer: Buffer): Promise<string> {
    const res = await uploadBufferToCloudinary(buffer, { folder: 'adslife/images', resource_type: 'image' });
    return res.secure_url;
  }

  /**
   * Makes an ad image with Pollinations (the free image API the web offer
   * generator uses) and keeps a copy on Cloudinary, so the offer image never
   * depends on Pollinations re-rendering it later.
   */
  async generateImage(title: string, imagePrompt: string | null): Promise<string> {
    const prompt = `${imagePrompt || `${title} product promotional photo`}, professional advertising photography, high detail, studio lighting, vibrant, no text`;
    // The free tier allows one image per ~45 s per server IP and is sometimes
    // overloaded (503), so wait and retry a few times before giving up.
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=768&model=flux&enhance=true&nologo=true&seed=${(Date.now() + attempt) % 100000}`;
      try {
        const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 90000 });
        const type = String(res.headers['content-type'] ?? '');
        if (!type.startsWith('image/')) throw new Error(`image service returned ${type || 'no content type'}`);
        return await this.storePhoto(Buffer.from(res.data));
      } catch (e: any) {
        lastErr = e;
        const status = e.response?.status;
        if (![402, 429, 500, 502, 503, 504].includes(status) || attempt === 3) break;
        const body = e.response?.data ? Buffer.from(e.response.data).toString('utf8') : '';
        const retryAfter = Number(body.match(/retry after (\d+)\s*s/i)?.[1] ?? e.response?.headers?.['retry-after'] ?? 20);
        const waitMs = Math.min(Math.max(retryAfter, 5), 45) * 1000 + 1000;
        this.logger.warn(`Image service busy (${status}), retrying in ${Math.round(waitMs / 1000)}s`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
    throw lastErr;
  }
}

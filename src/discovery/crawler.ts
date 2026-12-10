import axios from 'axios';

/**
 * Polite, dependency-free crawler for a shop's OWN website.
 *
 * - Identifies itself (BOT_UA) and obeys robots.txt (Allow/Disallow, longest
 *   match wins) for "*" and our own agent name.
 * - Stays on the shop's host, reads at most MAX_PAGES pages per run, waits
 *   between requests, caps response size and time.
 * - Plain HTTP only (no headless browser): JS-only sites yield little text,
 *   which is reported as such rather than worked around.
 */

export const BOT_NAME = 'AdsLifeOfferBot';
export const BOT_UA = `${BOT_NAME}/1.0 (+https://adslife.in/about)`;

export const MAX_PAGES = 6;
const REQUEST_GAP_MS = 1500;
const TIMEOUT_MS = 15000;
const MAX_BYTES = 10 * 1024 * 1024;

// URL path / link text that suggests a page lists promotions.
// Whole words only, so "salem" or "dealer" don't count as "sale"/"deal".
const OFFER_LINK_RE = /(?:^|[^a-z])(offers?|deals?|sales?|discounts?|promo(?:tions?|s)?|festiv[a-z]*|coupons?|cashback|clearance|savings)(?:[^a-z]|$)/i;
const STRONG_LINK_RE = /(?:^|[^a-z])(offers?|deals?|sales?|discounts?|promo(?:tions?|s)?)(?:[^a-z]|$)/i;
const SKIP_LINK_RE = /\.(pdf|jpe?g|png|gif|webp|svg|zip|mp4|mp3|docx?|xlsx?)(\?|$)|\/(login|signin|signup|register|cart|checkout|account|wishlist|careers?|jobs?|privacy|terms)\b|^mailto:|^tel:|^javascript:|^whatsapp:/i;

// A line of page text that looks like a concrete promotion.
const OFFER_TEXT_RE = /(\d{1,2}\s?%\s?(off|discount|cashback)|flat\s+(rs\.?|₹|inr)?\s?\d|buy\s+\d+\s+get\s+\d+|b\dg\d|up\s?to\s+\d{1,2}\s?%|upto\s+\d{1,2}\s?%|(rs\.?|₹|inr)\s?\d[\d,]*\s*(off|only)|save\s+(rs\.?|₹|inr)?\s?\d|cashback|coupon\s+code|use\s+code|promo\s+code|free\s+(delivery|gift|service|consultation|check)|combo\s+offer|special\s+offer|festive\s+offer|offer\s+valid|limited\s+period|making\s+charges?|\bsale\b)/i;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function normaliseSite(website: string): URL | null {
  const raw = website.trim();
  if (!raw) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = '';
    return u;
  } catch {
    return null;
  }
}

const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, '');

export interface FetchResult { url: string; html: string; status: number }

export async function fetchPage(url: string, accept = 'text/html,application/xhtml+xml'): Promise<FetchResult> {
  const res = await axios.get<string>(url, {
    headers: { 'User-Agent': BOT_UA, Accept: accept, 'Accept-Language': 'en-IN,en;q=0.8' },
    timeout: TIMEOUT_MS,
    maxContentLength: MAX_BYTES,
    maxRedirects: 4,
    responseType: 'text',
    transformResponse: (d) => d, // keep raw text, never JSON.parse
    validateStatus: () => true,
  });
  const finalUrl: string = (res.request as any)?.res?.responseUrl || url;
  return { url: finalUrl, html: typeof res.data === 'string' ? res.data : '', status: res.status };
}

// ── robots.txt ────────────────────────────────────────────────────────────

interface Rule { allow: boolean; path: string }

export class Robots {
  constructor(private readonly rules: Rule[], readonly sitemaps: string[]) {}

  static async load(origin: string): Promise<Robots> {
    try {
      const r = await fetchPage(`${origin}/robots.txt`, 'text/plain');
      // 4xx = no robots file = everything allowed. 5xx/unreachable = be safe.
      if (r.status >= 500) return new Robots([{ allow: false, path: '/' }], []);
      if (r.status >= 400) return new Robots([], []);
      return Robots.parse(r.html);
    } catch {
      return new Robots([{ allow: false, path: '/' }], []);
    }
  }

  static parse(txt: string): Robots {
    const groups: { agents: string[]; rules: Rule[] }[] = [];
    const sitemaps: string[] = [];
    let current: { agents: string[]; rules: Rule[] } | null = null;
    let lastWasAgent = false;
    for (const rawLine of txt.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*/, '').trim();
      const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const val = m[2].trim();
      if (key === 'sitemap') { if (val) sitemaps.push(val); continue; }
      if (key === 'user-agent') {
        if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
        current.agents.push(val.toLowerCase());
        lastWasAgent = true;
        continue;
      }
      lastWasAgent = false;
      if (!current) continue;
      if (key === 'disallow') { if (val) current.rules.push({ allow: false, path: val }); }
      else if (key === 'allow') { if (val) current.rules.push({ allow: true, path: val }); }
    }
    const me = BOT_NAME.toLowerCase();
    const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && me.includes(a)));
    const chosen = mine.length ? mine : groups.filter((g) => g.agents.includes('*'));
    return new Robots(chosen.flatMap((g) => g.rules), sitemaps);
  }

  allows(url: URL): boolean {
    const path = url.pathname + url.search;
    let best: Rule | null = null;
    for (const rule of this.rules) {
      if (!Robots.matches(rule.path, path)) continue;
      if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
    }
    return !best || best.allow;
  }

  private static matches(pattern: string, path: string): boolean {
    const anchored = pattern.endsWith('$');
    const body = (anchored ? pattern.slice(0, -1) : pattern)
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*');
    return new RegExp(`^${body}${anchored ? '$' : ''}`).test(path);
  }
}

// ── HTML → text ───────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘',
  rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', rupee: '₹', copy: '©',
};

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

export function htmlTitle(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim() : '';
}

export function htmlToText(html: string): string {
  const metas = [...html.matchAll(/<meta[^>]+(?:name|property)=["'](?:description|og:description|og:title)["'][^>]*>/gi)]
    .map((m) => m[0].match(/content=["']([^"']*)["']/i)?.[1] ?? '')
    .filter(Boolean);
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/header|\/footer|\/a|\/span|\/td)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities([...metas, body].join('\n'))
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter((l) => l.length > 1)
    .join('\n');
}

/** Lines that look like promotions, with one line of context either side. */
export function offerSnippets(text: string, maxChars = 3500, alreadySent?: Set<string>): string {
  const lines = text.split('\n');
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (l.length <= 400 && OFFER_TEXT_RE.test(l)) { keep.add(i - 1); keep.add(i); keep.add(i + 1); }
  });
  const out: string[] = [];
  let size = 0;
  for (const i of [...keep].sort((a, b) => a - b)) {
    const l = lines[i];
    if (!l || l.length > 400) continue;
    if (out[out.length - 1] === l) continue;
    if (alreadySent?.has(l)) continue; // header/banner text repeated on every page
    if (size + l.length > maxChars) break;
    alreadySent?.add(l);
    out.push(l);
    size += l.length + 1;
  }
  return out.join('\n');
}

export function looksLikeOffer(line: string): boolean {
  return OFFER_TEXT_RE.test(line);
}

// ── link discovery ────────────────────────────────────────────────────────

export function offerLinks(html: string, base: URL): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decodeEntities(m[1].trim());
    const label = m[2].replace(/<[^>]+>/g, ' ');
    if (SKIP_LINK_RE.test(href)) continue;
    if (!OFFER_LINK_RE.test(href) && !OFFER_LINK_RE.test(label)) continue;
    try {
      const u = new URL(href, base);
      if (!/^https?:$/.test(u.protocol) || bareHost(u.host) !== bareHost(base.host)) continue;
      u.hash = '';
      u.search = ''; // utm_* / ?page=N variants are the same page
      out.add(u.toString());
    } catch { /* bad href */ }
    if (out.size >= 20) break;
  }
  return [...out];
}

/** Offer-looking URLs from the site's sitemap (one level of sitemap index). */
export async function sitemapOfferUrls(origin: string, robots: Robots, host: string): Promise<string[]> {
  const candidates = robots.sitemaps.length ? robots.sitemaps.slice(0, 2) : [`${origin}/sitemap.xml`];
  const found = new Set<string>();
  for (const sm of candidates) {
    try {
      const r = await fetchPage(sm, 'application/xml,text/xml');
      if (r.status >= 400) continue;
      const locs = [...r.html.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decodeEntities(m[1]));
      const isIndex = /<sitemapindex/i.test(r.html);
      const pick = (u: string) => {
        try {
          const url = new URL(u);
          url.search = '';
          url.hash = '';
          if (bareHost(url.host) === bareHost(host) && OFFER_LINK_RE.test(url.pathname) && !SKIP_LINK_RE.test(url.pathname)) found.add(url.toString());
        } catch { /* skip */ }
      };
      if (isIndex) {
        // Child sitemaps whose own name hints at offers/pages; read at most two.
        const kids = locs.filter((l) => OFFER_LINK_RE.test(l) || /page/i.test(l)).slice(0, 2);
        for (const k of kids) {
          await sleep(REQUEST_GAP_MS);
          const kr = await fetchPage(k, 'application/xml,text/xml');
          if (kr.status < 400) [...kr.html.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].forEach((m) => pick(decodeEntities(m[1])));
        }
      } else {
        locs.forEach(pick);
      }
    } catch { /* no sitemap */ }
    if (found.size >= 10) break;
  }
  return [...found].slice(0, 10);
}

export interface CrawledPage { url: string; title: string; snippets: string }

export interface CrawlOutcome {
  pages: CrawledPage[];
  /** Human-readable reason when nothing useful was read. */
  problem: string | null;
}

/** Read the homepage plus a few offer-looking pages of one site. */
export async function crawlSite(website: string): Promise<CrawlOutcome> {
  const start = normaliseSite(website);
  if (!start) return { pages: [], problem: 'invalid website URL' };
  const origin = start.origin;
  const robots = await Robots.load(origin);
  if (!robots.allows(start)) return { pages: [], problem: 'robots.txt does not allow crawling' };

  const pages: CrawledPage[] = [];
  const seen = new Set<string>();
  const queue: string[] = [start.toString()];
  let firstStatus = 0;
  let sitemapDone = false;
  const sentLines = new Set<string>();
  // Strong offer words (offer/deal/sale/discount/promo) are read first.
  const enqueue = (links: string[]) => {
    for (const l of links) if (!seen.has(l) && !queue.includes(l)) queue.push(l);
    queue.sort((a, b) => Number(STRONG_LINK_RE.test(new URL(b).pathname)) - Number(STRONG_LINK_RE.test(new URL(a).pathname)));
  };

  while (queue.length && seen.size < MAX_PAGES) {
    const next = queue.shift()!;
    if (seen.has(next)) continue;
    const u = new URL(next);
    if (!robots.allows(u)) continue;
    seen.add(next);
    if (seen.size > 1) await sleep(REQUEST_GAP_MS);

    let res: FetchResult;
    try {
      res = await fetchPage(next);
    } catch (e: any) {
      if (pages.length === 0 && seen.size === 1) return { pages, problem: `site unreachable (${e.code || e.message})` };
      continue;
    }
    if (!firstStatus) firstStatus = res.status;
    if (res.status >= 400 || !/<html|<body|<div/i.test(res.html)) continue;

    const text = htmlToText(res.html);
    pages.push({ url: res.url, title: htmlTitle(res.html), snippets: offerSnippets(text, 3500, sentLines) });

    const base = new URL(res.url);
    enqueue(offerLinks(res.html, base));
    if (!sitemapDone) {
      sitemapDone = true;
      await sleep(REQUEST_GAP_MS);
      enqueue(await sitemapOfferUrls(origin, robots, base.host));
    }
  }

  if (!pages.length) {
    return { pages, problem: firstStatus >= 400 ? `site refused the request (HTTP ${firstStatus})` : 'no readable pages' };
  }
  if (!pages.some((p) => p.snippets.length >= 20)) {
    return { pages, problem: 'no offer text found on the site' };
  }
  return { pages, problem: null };
}

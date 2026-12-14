/** Date helpers in India time (shop owners think in IST, the server may not). */

const IST = 'Asia/Kolkata';

/** Today's date in India as YYYY-MM-DD. */
export function todayIst(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(now);
}

export function weekdayIst(now = new Date()): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: IST, weekday: 'long' }).format(now);
}

/** Adds days to a YYYY-MM-DD date. */
export function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isYmd(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
}

/** "21 Dec" / "21 Dec 2027" (year only when not this year). */
export function prettyDate(ymd: string | null | undefined): string {
  if (!ymd || !isYmd(ymd)) return '';
  const d = new Date(`${ymd}T00:00:00Z`);
  const sameYear = ymd.slice(0, 4) === todayIst().slice(0, 4);
  return d.toLocaleDateString('en-IN', {
    day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC',
  });
}

/**
 * Calendar date of an offer's valid_from / valid_until. OffersService stores
 * them as `new Date('YYYY-MM-DDT23:59:59')` — the server's local wall clock,
 * read back the same way — so the server-local date is the date the owner
 * picked, whatever the server's time zone.
 */
export function offerYmd(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

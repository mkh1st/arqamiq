/**
 * Business dates are 'YYYY-MM-DD' in Asia/Dhaka (UTC+6), never the UTC date: after 18:00 UTC it is
 * already tomorrow in Bangladesh (LEDGER_RULES §2). Never use toISOString().slice(0, 10) for these.
 */
const DHAKA = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit' });

export function toEntryDate(d: Date): string {
  if (Number.isNaN(d.getTime())) throw new RangeError('invalid Date');
  const p: Record<string, string> = {};
  for (const part of DHAKA.formatToParts(d)) p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day}`;
}

/** Today's business date. `now` is injectable for tests. */
export const todayDhaka = (now: Date = new Date()): string => toEntryDate(now);

/** True for a real calendar date written exactly as YYYY-MM-DD (ASCII digits). */
export function isEntryDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/** Fiscal year = calendar year (Jan-Dec); the DB CHECK is fiscal_year = year(entry_date). */
export function fiscalYear(entryDate: string): number {
  if (!isEntryDate(entryDate)) throw new RangeError(`invalid entry date: ${entryDate}`);
  return Number(entryDate.slice(0, 4));
}

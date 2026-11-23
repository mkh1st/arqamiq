/**
 * Money is INTEGER POISHA (৳1 = 100). Parse and format only with these helpers
 * (LEDGER_RULES §2): never parseFloat, never Number(x) * 100, never toFixed for maths.
 */
export const MAX_POISHA = Number.MAX_SAFE_INTEGER; // ৳90,071,992,547,409.91

export type MoneyErrorCode = 'EMPTY' | 'INVALID' | 'TOO_MANY_DECIMALS' | 'TOO_LARGE' | 'NOT_INTEGER';

export class MoneyError extends Error {
  constructor(
    public readonly code: MoneyErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'MoneyError';
  }
}

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

/** Bangla digits (০-৯) → ASCII. Everything else is left untouched. */
export function normalizeDigits(s: string): string {
  return s.replace(/[০-৯]/g, (c) => String(BN_DIGITS.indexOf(c)));
}

// Integer part: plain digits, or grouped by commas the Western (1,250,000) or lakh (12,50,000) way.
const GROUPED = /^\d{1,3}(?:,\d{2,3})+$/;

/**
 * Parse what a person typed ("1,250.50", "১২৫০.৫০", "৳ 1,25,000", ".5") into integer poisha.
 * Strict on purpose: no sign, no exponent, at most 2 decimals (never rounds), no inner spaces.
 * Zero is accepted here; the caller (zod / DB CHECK) decides whether 0 is allowed.
 */
export function toPoisha(input: string): number {
  let s = normalizeDigits(input).trim();
  if (s.startsWith('৳')) s = s.slice(1).trim();
  if (s === '') throw new MoneyError('EMPTY');

  const m = /^([\d,]*)(?:\.(\d*))?$/.exec(s);
  if (!m) throw new MoneyError('INVALID');
  const intPart = m[1] ?? '';
  const frac = m[2] ?? '';
  if (intPart === '' && frac === '') throw new MoneyError('INVALID'); // "." alone
  if (intPart !== '' && !/^\d+$/.test(intPart) && !GROUPED.test(intPart)) throw new MoneyError('INVALID');
  if (frac.length > 2) throw new MoneyError('TOO_MANY_DECIMALS');

  const total = BigInt(intPart.replace(/,/g, '') || '0') * 100n + BigInt(frac.padEnd(2, '0'));
  if (total > BigInt(MAX_POISHA)) throw new MoneyError('TOO_LARGE');
  return Number(total);
}

export type Locale = 'bn' | 'en';

// Currency patterns in Intl put the symbol after the number for bn and use Western grouping for
// en-BD, so format the number alone: bn-BD (Bangla digits) and en-IN (ASCII digits) both group
// in lakhs (12,34,567.00).
const NUM = {
  bn: new Intl.NumberFormat('bn-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  en: new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
};

/** 125050 → "৳১,২৫০.৫০" (bn) / "৳1,250.50" (en). Exact: the amount is formatted from a decimal string. */
export function formatTaka(poisha: number, locale: Locale): string {
  if (!Number.isSafeInteger(poisha)) {
    throw new MoneyError(Number.isInteger(poisha) ? 'TOO_LARGE' : 'NOT_INTEGER', `not a safe integer: ${poisha}`);
  }
  const neg = poisha < 0;
  const a = Math.abs(poisha);
  const paisa = a % 100;
  const taka = (a - paisa) / 100; // exact: a - paisa is a multiple of 100
  // A digit string is a valid StringNumericLiteral; Intl formats it exactly (no float step).
  const decimal = `${taka}.${String(paisa).padStart(2, '0')}` as `${number}`;
  return `${neg ? '-' : ''}৳${NUM[locale].format(decimal)}`;
}

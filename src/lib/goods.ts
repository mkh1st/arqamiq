import { normalizeDigits, type Locale } from './money';

/**
 * Goods quantities are stored as INTEGER milli-units (1.5 -> 1500, 1 unit = 1000 milli-units).
 * Parse and format strictly with decimal string / BigInt math (LEDGER_RULES §2): never JS floats.
 */
export const MAX_MILLI_UNITS = Number.MAX_SAFE_INTEGER;

export type QuantityErrorCode = 'EMPTY' | 'INVALID' | 'TOO_MANY_DECIMALS' | 'TOO_LARGE' | 'NOT_INTEGER';

export class QuantityError extends Error {
  constructor(
    public readonly code: QuantityErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'QuantityError';
  }
}

const GROUPED = /^\d{1,3}(?:,\d{2,3})+$/;

/**
 * Parse a decimal quantity string ("1.5", "১.৫", "1,250.125", ".5") into integer milli-units.
 * Strict on purpose: no sign, no exponent, at most 3 decimals (never rounds), no inner spaces.
 */
export function toMilliUnits(input: string): number {
  const s = normalizeDigits(input).trim();
  if (s === '') throw new QuantityError('EMPTY');

  const m = /^([\d,]*)(?:\.(\d*))?$/.exec(s);
  if (!m) throw new QuantityError('INVALID');
  const intPart = m[1] ?? '';
  const frac = m[2] ?? '';
  if (intPart === '' && frac === '') throw new QuantityError('INVALID');
  if (intPart !== '' && !/^\d+$/.test(intPart) && !GROUPED.test(intPart)) throw new QuantityError('INVALID');
  if (frac.length > 3) throw new QuantityError('TOO_MANY_DECIMALS');

  const total = BigInt(intPart.replace(/,/g, '') || '0') * 1000n + BigInt(frac.padEnd(3, '0'));
  if (total > BigInt(MAX_MILLI_UNITS)) throw new QuantityError('TOO_LARGE');
  return Number(total);
}

/**
 * Pure quantity parser for client & server forms (Bangla or ASCII digits, up to 3 decimal places).
 * Returns `null` when empty so UI validation can display exact field messages.
 */
export function parseQuantitySafe(raw: string): {
  milli: number | null;
  error: 'required' | 'invalid' | 'tooManyDecimals' | 'tooLarge' | 'mustBePositive' | null;
} {
  if (!raw.trim()) return { milli: null, error: null };
  try {
    const milli = toMilliUnits(raw);
    if (milli < 1) return { milli: null, error: 'mustBePositive' };
    return { milli, error: null };
  } catch (e) {
    if (e instanceof QuantityError) {
      if (e.code === 'EMPTY') return { milli: null, error: 'required' };
      if (e.code === 'TOO_MANY_DECIMALS') return { milli: null, error: 'tooManyDecimals' };
      if (e.code === 'TOO_LARGE') return { milli: null, error: 'tooLarge' };
    }
    return { milli: null, error: 'invalid' };
  }
}

const FMT_WHOLE = {
  bn: new Intl.NumberFormat('bn-BD', { maximumFractionDigits: 0 }),
  en: new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }),
};

const FMT_DEC: Record<Locale, [Intl.NumberFormat, Intl.NumberFormat, Intl.NumberFormat]> = {
  bn: [
    new Intl.NumberFormat('bn-BD', { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
    new Intl.NumberFormat('bn-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    new Intl.NumberFormat('bn-BD', { minimumFractionDigits: 3, maximumFractionDigits: 3 }),
  ],
  en: [
    new Intl.NumberFormat('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
    new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    new Intl.NumberFormat('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 3 }),
  ],
};

/** 1500 -> "১.৫" (bn) / "1.5" (en); 10000 -> "১০" (bn) / "10" (en). Exact string formatting. */
export function formatQuantity(milli: number, locale: Locale): string {
  if (!Number.isSafeInteger(milli)) {
    throw new QuantityError(Number.isInteger(milli) ? 'TOO_LARGE' : 'NOT_INTEGER', `not a safe integer: ${milli}`);
  }
  const neg = milli < 0;
  const a = Math.abs(milli);
  const frac = a % 1000;
  const whole = (a - frac) / 1000;
  const fracStr = frac === 0 ? '' : String(frac).padStart(3, '0').replace(/0+$/, '');
  const decimal = (fracStr ? `${whole}.${fracStr}` : `${whole}`) as `${number}`;
  const formatted =
    fracStr.length === 0
      ? FMT_WHOLE[locale].format(decimal)
      : FMT_DEC[locale][fracStr.length - 1]!.format(decimal);
  return `${neg ? '−' : ''}${formatted}`;
}

/** Formats integer milli-units as an ungrouped ASCII decimal string (`2500 -> "2.5"`, `1000 -> "1"`) for form inputs. */
export function milliToInputString(milli: number): string {
  if (!Number.isSafeInteger(milli) || milli < 0) {
    throw new QuantityError(Number.isInteger(milli) ? 'TOO_LARGE' : 'NOT_INTEGER', `invalid milli-units: ${milli}`);
  }
  const frac = milli % 1000;
  const whole = (milli - frac) / 1000;
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
}

/**
 * Exact BigInt pro-rata carrying book value out (`LEDGER_RULES` §5.4).
 * When `quantityMilli === remainingMilli`, returns the entire remaining `bookValue` so rounding never leaves dust.
 */
export function calculateProRataBookValue(
  bookValue: number,
  quantityMilli: number,
  remainingMilli: number,
): number {
  if (
    !Number.isSafeInteger(bookValue) ||
    !Number.isSafeInteger(quantityMilli) ||
    !Number.isSafeInteger(remainingMilli) ||
    bookValue < 0 ||
    remainingMilli <= 0 ||
    quantityMilli <= 0 ||
    quantityMilli > remainingMilli
  ) {
    throw new QuantityError('INVALID', 'invalid pro-rata inputs');
  }
  if (bookValue === 0) return 0;
  if (quantityMilli === remainingMilli) return bookValue;
  const out = (BigInt(bookValue) * BigInt(quantityMilli) + BigInt(remainingMilli) / 2n) / BigInt(remainingMilli);
  return Number(out);
}

export type ReceiptBookRangeMap = Record<string, [number, number]>;

export interface ActiveReceiptBookRanges {
  ranges: ReceiptBookRangeMap;
  usedPages: number[];
}

export type ParsedReceiptPage =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'page'; page: number; canonical: string };

export type ReceiptBookPageCheck =
  | { status: 'empty' }
  | { status: 'no_books' }
  | { status: 'invalid_format' }
  | { status: 'out_of_range'; page: number; canonical: string }
  | { status: 'already_used'; page: number; canonical: string; bookNumber: string }
  | { status: 'valid'; page: number; canonical: string; bookNumber: string };

export function toAsciiDigits(raw: string): string {
  return raw.replace(/[০-৯]/g, (ch) => String(ch.charCodeAt(0) - 0x09e6));
}

export function localizeDigits(raw: string, locale: 'bn' | 'en'): string {
  if (locale === 'en') return raw;
  return raw.replace(/[0-9]/g, (ch) => String.fromCharCode(0x09e6 + ch.charCodeAt(0) - 48));
}

/**
 * Parses a paper receipt page number (Bangla or English digits) into a canonical positive integer string.
 * Strips leading zeros (e.g. "0105" / "০১০৫" -> "105") to match the DB trigger canonical check.
 */
export function parseReceiptPageNumber(raw: string | null | undefined): ParsedReceiptPage {
  if (typeof raw !== 'string') return { kind: 'empty' };
  const trimmed = raw.replace(/[\s\u00a0\u200b-\u200d\ufeff]+/g, ' ').trim();
  if (trimmed === '') return { kind: 'empty' };
  const digits = toAsciiDigits(trimmed);
  if (!/^\d+$/.test(digits)) return { kind: 'invalid' };
  const page = Number(digits);
  if (!Number.isSafeInteger(page) || page < 1 || page > 999_999) {
    return { kind: 'invalid' };
  }
  return { kind: 'page', page, canonical: String(page) };
}

/**
 * Checks a user-typed paper receipt page number against the posting member's active receipt book
 * range map and used pages. Empty input is valid (the slip field is optional).
 */
export function checkReceiptBookPage(
  raw: string,
  bookRanges: ActiveReceiptBookRanges,
  extraUsedPages?: readonly number[],
): ReceiptBookPageCheck {
  const parsed = parseReceiptPageNumber(raw);
  if (parsed.kind === 'empty') return { status: 'empty' };

  const entries = Object.entries(bookRanges.ranges);
  if (entries.length === 0) return { status: 'no_books' };
  if (parsed.kind === 'invalid') return { status: 'invalid_format' };

  const match = entries.find(([, [from, to]]) => parsed.page >= from && parsed.page <= to);
  if (!match) {
    return { status: 'out_of_range', page: parsed.page, canonical: parsed.canonical };
  }

  const [bookNumber] = match;
  if (bookRanges.usedPages.includes(parsed.page) || extraUsedPages?.includes(parsed.page)) {
    return { status: 'already_used', page: parsed.page, canonical: parsed.canonical, bookNumber };
  }

  return { status: 'valid', page: parsed.page, canonical: parsed.canonical, bookNumber };
}

/**
 * Formats a paper slip for staff display (`বই ০১ · পৃষ্ঠা ১০৫` / `Book 01 · Page 105`).
 * Legacy free-text slips (`bookNumber === null`) are returned unchanged.
 */
export function formatPaperSlipDisplay(
  slipNumber: string | null | undefined,
  bookNumber: string | null | undefined,
  locale: 'bn' | 'en',
): string | null {
  if (!slipNumber) return null;
  if (!bookNumber) return slipNumber;
  if (locale === 'bn') {
    return `বই ${localizeDigits(bookNumber, 'bn')} · পৃষ্ঠা ${localizeDigits(slipNumber, 'bn')}`;
  }
  return `Book ${bookNumber} · Page ${slipNumber}`;
}

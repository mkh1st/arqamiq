import { MoneyError, toPoisha } from '@/lib/money';
import type { EntryHeadOption, EntrySubtypeOption } from '@/server/reports/entry-options';

/** Filters active heads matching the selected entry type and fund scope. */
export function filterHeadsForFund(
  heads: readonly EntryHeadOption[],
  kind: 'income' | 'expense',
  fundId: string,
): EntryHeadOption[] {
  return heads.filter((h) => h.kind === kind && (h.scope === 'global' || h.allowedFundIds.includes(fundId)));
}

/** Filters active sub-types belonging to the currently chosen head. */
export function filterSubtypesForHead(subtypes: readonly EntrySubtypeOption[], headId: string): EntrySubtypeOption[] {
  return subtypes.filter((s) => s.headId === headId);
}

/**
 * Pure poisha parser for entry amount inputs (Bangla or ASCII digits, never JS floats).
 * Returns `null` when empty or invalid so UI validation shows an exact field code.
 */
export function parseAmountSafe(raw: string): { poisha: number | null; error: 'required' | 'invalid' | 'tooManyDecimals' | 'tooLarge' | 'mustBePositive' | null } {
  if (!raw.trim()) return { poisha: null, error: null };
  try {
    const poisha = toPoisha(raw);
    if (poisha < 1) return { poisha: null, error: 'mustBePositive' };
    return { poisha, error: null };
  } catch (e) {
    if (e instanceof MoneyError) {
      if (e.code === 'EMPTY') return { poisha: null, error: 'required' };
      if (e.code === 'TOO_MANY_DECIMALS') return { poisha: null, error: 'tooManyDecimals' };
      if (e.code === 'TOO_LARGE') return { poisha: null, error: 'tooLarge' };
    }
    return { poisha: null, error: 'invalid' };
  }
}

/** Generates a 36-char client idempotency key safe for `idempotencyKeySchema`. */
export function newIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `entry-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

import { TenantError } from '@/db/repo';
import { AuthzError } from '@/server/auth/rbac';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from './error-codes';

export { LEDGER_ERROR_CODES, type LedgerErrorCode };

export interface ActionOk<T> {
  ok: true;
  data: T;
}

export interface ActionErr<C extends string = LedgerErrorCode> {
  ok: false;
  code: C;
  fieldErrors?: Record<string, string[]>;
}

export type ActionResult<T, C extends string = LedgerErrorCode> = ActionOk<T> | ActionErr<C>;

const KNOWN_CODES: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);

export class LedgerError extends Error {
  constructor(
    public readonly code: LedgerErrorCode,
    public readonly fieldErrors?: Record<string, string[]>,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'LedgerError';
  }
}

function collectMessages(err: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<unknown>();
  const stack: unknown[] = [err];

  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === null || cur === undefined) continue;
    if (typeof cur === 'string') {
      out.push(cur);
      continue;
    }
    if (typeof cur !== 'object') continue;
    if (seen.has(cur)) continue;
    seen.add(cur);

    const rec = cur as { message?: unknown; cause?: unknown; errors?: unknown };
    if (typeof rec.message === 'string' && rec.message.length > 0) out.push(rec.message);
    if (rec.cause !== undefined) stack.push(rec.cause);
    if (Array.isArray(rec.errors)) {
      for (const nested of rec.errors) stack.push(nested);
    }
  }
  return out;
}

/**
 * Translates any application or database trigger error into a safe `{ ok: false, code }` result.
 * Raw SQLite / Drizzle messages are never returned to the caller.
 */
export function mapLedgerError(err: unknown): ActionErr<LedgerErrorCode> {
  if (err instanceof LedgerError) {
    return err.fieldErrors
      ? { ok: false, code: err.code, fieldErrors: err.fieldErrors }
      : { ok: false, code: err.code };
  }
  if (err instanceof AuthzError) {
    return { ok: false, code: err.code };
  }
  if (err instanceof TenantError) {
    if (err.code === 'NOT_FOUND') return { ok: false, code: 'NOT_FOUND' };
    if (err.code === 'TENANT_SUSPENDED') return { ok: false, code: 'TENANT_SUSPENDED' };
    return { ok: false, code: 'FORBIDDEN' };
  }

  for (const msg of collectMessages(err)) {
    const triggerMatch = /(?:LEDGER|SECURITY):([A-Z0-9_]+)/.exec(msg);
    if (triggerMatch?.[1] && KNOWN_CODES.has(triggerMatch[1])) {
      return { ok: false, code: triggerMatch[1] as LedgerErrorCode };
    }
    if (msg.includes('je_idem_uq') || (msg.includes('journal_entries.tenant_id') && msg.includes('journal_entries.idempotency_key'))) {
      return { ok: false, code: 'IDEMPOTENCY_CONFLICT' };
    }
    if (msg.includes('je_reverses_uq') || msg.includes('journal_entries.reverses_entry_id')) {
      return { ok: false, code: 'ALREADY_REVERSED' };
    }
    if (msg.includes('att_size_ck')) {
      return { ok: false, code: 'INVALID_ATTACHMENT' };
    }
    if (msg.includes('je_fy_ck') || msg.includes('je_amount_ck') || msg.includes('je_reversal_ck')) {
      return { ok: false, code: 'INVALID_INPUT' };
    }
    if (msg.includes('ift_idem_uq')) {
      return { ok: false, code: 'IDEMPOTENCY_CONFLICT' };
    }
    if (msg.includes('ift_entry_uq')) {
      return { ok: false, code: 'TRANSFER_ENTRY_MISMATCH' };
    }
    if (msg.includes('ift_tamleek_len_ck')) {
      return { ok: false, code: 'TAMLEEK_REQUIRED' };
    }
    if (msg.includes('ift_funds_ck') || msg.includes('ift_amount_ck') || msg.includes('ift_reason_ck')) {
      return { ok: false, code: 'INVALID_INPUT' };
    }
    if (
      msg.includes('loans_principal_ck') ||
      msg.includes('loans_repaid_ck') ||
      msg.includes('loans_dir_ck') ||
      msg.includes('lp_amount_ck') ||
      msg.includes('parties_type_ck')
    ) {
      return { ok: false, code: 'INVALID_INPUT' };
    }
    if (
      msg.includes('pi_provider_txn_uq') ||
      (msg.includes('payment_intents.provider') && msg.includes('payment_intents.provider_txn_id'))
    ) {
      return { ok: false, code: 'PAYMENT_DUPLICATE_TXN' };
    }
    if (msg.includes('pi_entry_uq')) {
      return { ok: false, code: 'IDEMPOTENCY_CONFLICT' };
    }
    if (
      msg.includes('je_receipt_book_page_uq') ||
      (msg.includes('journal_entries.receipt_book_id') && msg.includes('journal_entries.slip_number'))
    ) {
      return { ok: false, code: 'RECEIPT_PAGE_ALREADY_USED' };
    }
  }

  return { ok: false, code: 'SERVER_ERROR' };
}

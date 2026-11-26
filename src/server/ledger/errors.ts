import { TenantError } from '@/db/repo';
import { AuthzError } from '@/server/auth/rbac';

/**
 * Every ledger/security error code that can be returned to the UI.
 * Must stay in 1-to-1 sync with RAISE(ABORT, 'LEDGER|SECURITY:<CODE>') in src/db/triggers.sql
 * and with `errors.ledger.<CODE>` in src/i18n/messages/{bn,en}.json (enforced by errors.test.ts).
 */
export const LEDGER_ERROR_CODES = [
  // DB triggers (src/db/triggers.sql)
  'INSERT_MUST_BE_DRAFT',
  'POSTED_IMMUTABLE',
  'POST_CHANGES_FIELDS',
  'UNBALANCED',
  'TOO_FEW_LINES',
  'AMOUNT_MISMATCH',
  'PERIOD_LOCKED',
  'BAD_REVERSAL',
  'TENANT_SUSPENDED',
  'ENTRY_NOT_DRAFT',
  'ACCOUNT_MISMATCH',
  'LINES_IMMUTABLE',
  'NEGATIVE_BALANCE',
  'NEGATIVE_INVENTORY',
  'ACCOUNT_IMMUTABLE',
  'RECEIPT_IMMUTABLE',
  'ALLOC_ENTRY_NOT_POSTED',
  'ALLOC_PERIOD_WAIVED',
  'ALLOC_IMMUTABLE',
  'TAMLEEK_REQUIRED',
  'TRANSFER_STATE',
  'TRANSFER_TENANT_MISMATCH',
  'TRANSFER_FIELDS_IMMUTABLE',
  'APPROVER_NOT_ADMIN',
  'ADMIN_COUNT_MISMATCH',
  'APPROVAL_MODE_INVALID',
  'MAKER_CHECKER_REQUIRED',
  'TRANSFER_ENTRY_MISMATCH',
  'TRANSFER_NO_DELETE',
  'FUND_CHANGE_BLOCKED',
  'ADMIN_CHANGE_BLOCKED',
  'TRANSFER_FINAL',
  'AUDIT_IMMUTABLE',
  'NOT_SUPER_ADMIN',
  'TARGET_IS_SUPER_ADMIN',
  'TARGET_NOT_MEMBER',
  'IMPERSONATION_TOO_LONG',
  'IMPERSONATION_IMMUTABLE',
  // App-level validation, authz, master-data & business rules
  'INVALID_INPUT',
  'FORBIDDEN',
  'READ_ONLY',
  'NOT_FOUND',
  'IDEMPOTENCY_CONFLICT',
  'FUND_INACTIVE',
  'HEAD_INACTIVE',
  'HEAD_KIND_MISMATCH',
  'HEAD_NOT_IN_FUND',
  'SYSTEM_HEAD_FORBIDDEN',
  'SUBTYPE_MISMATCH',
  'SUBTYPE_INACTIVE',
  'PAYMENT_METHOD_INACTIVE',
  'DONOR_INACTIVE',
  'VOUCHER_REQUIRED',
  'INVALID_ATTACHMENT',
  'FUTURE_DATE',
  'BACKDATE_EXCEEDED',
  'ALREADY_REVERSED',
  'SERVER_ERROR',
] as const;

export type LedgerErrorCode = (typeof LEDGER_ERROR_CODES)[number];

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
  }

  return { ok: false, code: 'SERVER_ERROR' };
}

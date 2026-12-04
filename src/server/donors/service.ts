import { eq } from 'drizzle-orm';
import type { ZodError } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps, type TenantWriter } from '@/db/repo';
import { normalizeDigits } from '@/lib/money';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { mapLedgerError, type ActionErr, type ActionResult, type LedgerErrorCode } from '@/server/ledger/errors';
import { generateDonorPin, hashDonorPin } from './pin';
import {
  createDonorSchema,
  listDonorsQuerySchema,
  resetDonorPinSchema,
  toggleDonorActiveSchema,
  updateDonorSchema,
} from './schemas';

export const DONOR_EXTRA_ERROR_CODES = ['DUPLICATE_CODE', 'DUPLICATE_MOBILE'] as const;
export type DonorErrorCode = LedgerErrorCode | (typeof DONOR_EXTRA_ERROR_CODES)[number];

export class DonorError extends Error {
  constructor(
    public readonly code: DonorErrorCode,
    public readonly fieldErrors?: Record<string, string[]>,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'DonorError';
  }
}

export interface AuditRequestMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface DonorDto {
  id: string;
  donorCode: string;
  name: string;
  nameBn: string | null;
  mobile: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  isActive: boolean;
  hasPin: boolean;
  createdAtIso: string;
}

export interface CreateDonorResultData {
  donor: DonorDto;
  initialPin: string | null;
}

export interface ResetDonorPinResultData {
  donorId: string;
  donorCode: string;
  pin: string;
}

type DonorRow = typeof tables.donors.$inferSelect;

function zodFieldErrors(err: ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '_root';
    out[key] = out[key] ?? [];
    out[key]!.push(issue.message);
  }
  return out;
}

function parseOrThrow<T>(
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: ZodError } },
  input: unknown,
): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new DonorError('INVALID_INPUT', zodFieldErrors(parsed.error));
  return parsed.data;
}

function collectErrorMessages(err: unknown): string[] {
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
    if (typeof cur !== 'object' || seen.has(cur)) continue;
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

export function mapDonorError(err: unknown): ActionErr<DonorErrorCode> {
  if (err instanceof DonorError) {
    return err.fieldErrors ? { ok: false, code: err.code, fieldErrors: err.fieldErrors } : { ok: false, code: err.code };
  }
  for (const msg of collectErrorMessages(err)) {
    if (
      msg.includes('donors_tenant_code_uq') ||
      msg.includes('donors_code_uq') ||
      (msg.includes('UNIQUE constraint failed') && msg.includes('donors.donor_code'))
    ) {
      return { ok: false, code: 'DUPLICATE_CODE', fieldErrors: { donorCode: ['duplicate'] } };
    }
  }
  return mapLedgerError(err);
}

/** Projects a safe DonorDto — never exposes `pinHash`, `pinFailedAttempts`, or `pinLockedUntil`. */
export function toDonorDto(row: DonorRow): DonorDto {
  return {
    id: row.id,
    donorCode: row.donorCode,
    name: row.name,
    nameBn: row.nameBn ?? null,
    mobile: row.mobile ?? null,
    email: row.email ?? null,
    address: row.address ?? null,
    notes: row.notes ?? null,
    isActive: row.isActive,
    hasPin: Boolean(row.pinHash),
    createdAtIso: row.createdAt.toISOString(),
  };
}

function donorAuditSnapshot(row: DonorRow) {
  return {
    id: row.id,
    donorCode: row.donorCode,
    name: row.name,
    nameBn: row.nameBn ?? null,
    mobile: row.mobile ?? null,
    email: row.email ?? null,
    address: row.address ?? null,
    notes: row.notes ?? null,
    isActive: row.isActive,
    hasPin: Boolean(row.pinHash),
  };
}

const AUTO_CODE_RE = /^D-(\d+)$/i;

function nextAutoDonorCode(existingRows: readonly DonorRow[]): string {
  let maxSeq = 0;
  for (const row of existingRows) {
    const m = AUTO_CODE_RE.exec(row.donorCode);
    if (m?.[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isSafeInteger(n) && n > maxSeq) maxSeq = n;
    }
  }
  const next = maxSeq + 1;
  return `D-${String(next).padStart(4, '0')}`;
}

async function assertUniqueMobile(w: TenantWriter, mobile: string | null, excludeId?: string): Promise<void> {
  if (!mobile) return;
  const matches = await w.select(tables.donors, eq(tables.donors.mobile, mobile));
  if (matches.some((d) => d.id !== excludeId)) {
    throw new DonorError('DUPLICATE_MOBILE', { mobile: ['duplicate'] });
  }
}

function matchesSearch(d: DonorRow, query: string): boolean {
  if (!query) return true;
  const qLower = query.toLowerCase();
  const qDigits = normalizeDigits(query).replace(/[\s()-]/g, '');
  const qE164Prefix = qDigits.startsWith('0') ? `+880${qDigits.slice(1)}` : qDigits;

  if (d.name.toLowerCase().includes(qLower)) return true;
  if (d.nameBn && d.nameBn.toLowerCase().includes(qLower)) return true;
  if (d.donorCode.toLowerCase().includes(qLower)) return true;
  if (d.mobile) {
    const mLower = d.mobile.toLowerCase();
    if (mLower.includes(qLower)) return true;
    if (qDigits.length > 0 && (mLower.includes(qDigits) || mLower.includes(qE164Prefix))) return true;
  }
  return false;
}

/**
 * Lists or searches donors for the current tenant.
 * Requires `donor.quickadd` (allows collector, cashier, inst_admin). Never returns `pinHash`.
 */
export async function listDonors(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawQuery?: unknown,
): Promise<ActionResult<DonorDto[], DonorErrorCode>> {
  try {
    requireCan(ctx, 'donor.quickadd');
    const q = parseOrThrow(listDonorsQuerySchema, rawQuery);
    const tdb = createTenantDb(ctx, deps);
    const all = q.includeInactive
      ? await tdb.select(tables.donors)
      : await tdb.select(tables.donors, eq(tables.donors.isActive, true));

    const filtered = all
      .filter((d) => matchesSearch(d, q.query))
      .sort(
        (a, b) =>
          Number(b.isActive) - Number(a.isActive) ||
          a.name.localeCompare(b.name) ||
          a.donorCode.localeCompare(b.donorCode),
      )
      .slice(0, q.limit)
      .map(toDonorDto);

    return { ok: true, data: filtered };
  } catch (err) {
    return mapDonorError(err);
  }
}

/**
 * Creates a donor in the current tenant with an auto-generated gapless `donorCode` (`D-0001`, ...)
 * unless overridden, optional scrypt-hashed 6-digit PIN (`issuePin`), and a `donor.create` audit row.
 */
export async function createDonor(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<CreateDonorResultData, DonorErrorCode>> {
  try {
    requireCan(ctx, 'donor.quickadd');
    assertWritable(ctx);
    const input = parseOrThrow(createDonorSchema, rawInput);
    if (input.issuePin) {
      requireCan(ctx, 'donor.pin.reset');
    }
    const tdb = createTenantDb(ctx, deps);

    const data = await tdb.write(async (w): Promise<CreateDonorResultData> => {
      await assertUniqueMobile(w, input.mobile);

      const existingAll = await w.select(tables.donors);
      const donorCode = input.donorCode ?? nextAutoDonorCode(existingAll);
      if (existingAll.some((d) => d.donorCode.toUpperCase() === donorCode.toUpperCase())) {
        throw new DonorError('DUPLICATE_CODE', { donorCode: ['duplicate'] });
      }

      const initialPin = input.issuePin ? generateDonorPin() : null;
      const pinHash = initialPin ? hashDonorPin(initialPin) : null;
      const now = new Date();

      const created = await w.insert(tables.donors, {
        id: ulid(),
        donorCode,
        name: input.name,
        nameBn: input.nameBn,
        mobile: input.mobile,
        email: input.email,
        address: input.address,
        notes: input.notes,
        pinHash,
        pinFailedAttempts: 0,
        pinLockedUntil: null,
        isActive: true,
        createdBy: ctx.user.id,
        createdAt: now,
        updatedAt: now,
      });

      await audit(w, ctx, {
        action: 'donor.create',
        entityType: 'donor',
        entityId: created.id,
        before: null,
        after: donorAuditSnapshot(created),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });

      return { donor: toDonorDto(created), initialPin };
    });

    return { ok: true, data };
  } catch (err) {
    return mapDonorError(err);
  }
}

/**
 * Updates donor profile fields (cashier/inst_admin only via `donor.manage`) and writes a `donor.update` audit row.
 */
export async function updateDonor(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<DonorDto, DonorErrorCode>> {
  try {
    requireCan(ctx, 'donor.manage');
    assertWritable(ctx);
    const input = parseOrThrow(updateDonorSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const data = await tdb.write(async (w) => {
      const existing = await w.require(tables.donors, input.id);
      await assertUniqueMobile(w, input.mobile, existing.id);

      const updated = await w.update(tables.donors, existing.id, {
        name: input.name,
        nameBn: input.nameBn,
        mobile: input.mobile,
        email: input.email,
        address: input.address,
        notes: input.notes,
        updatedAt: new Date(),
      });
      if (!updated) throw new DonorError('NOT_FOUND');

      await audit(w, ctx, {
        action: 'donor.update',
        entityType: 'donor',
        entityId: existing.id,
        before: donorAuditSnapshot(existing),
        after: donorAuditSnapshot(updated),
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });

      return toDonorDto(updated);
    });

    return { ok: true, data };
  } catch (err) {
    return mapDonorError(err);
  }
}

/**
 * Soft-activates or deactivates a donor (zero hard deletes). Requires `donor.manage`.
 */
export async function toggleDonorActive(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<DonorDto, DonorErrorCode>> {
  try {
    requireCan(ctx, 'donor.manage');
    assertWritable(ctx);
    const input = parseOrThrow(toggleDonorActiveSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const data = await tdb.write(async (w) => {
      const existing = await w.require(tables.donors, input.id);
      const updated = await w.update(tables.donors, existing.id, {
        isActive: input.isActive,
        updatedAt: new Date(),
      });
      if (!updated) throw new DonorError('NOT_FOUND');

      await audit(w, ctx, {
        action: input.isActive ? 'donor.activate' : 'donor.deactivate',
        entityType: 'donor',
        entityId: existing.id,
        before: { isActive: existing.isActive },
        after: { isActive: updated.isActive },
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });

      return toDonorDto(updated);
    });

    return { ok: true, data };
  } catch (err) {
    return mapDonorError(err);
  }
}

/**
 * Generates a fresh 6-digit Donor PIN, stores its scrypt hash, clears any lockouts,
 * writes an audited `donor.pin.reset` event (NEVER storing the plain PIN), and returns the PIN once.
 */
export async function resetDonorPin(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<ResetDonorPinResultData, DonorErrorCode>> {
  try {
    requireCan(ctx, 'donor.pin.reset');
    assertWritable(ctx);
    const input = parseOrThrow(resetDonorPinSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const data = await tdb.write(async (w): Promise<ResetDonorPinResultData> => {
      const existing = await w.require(tables.donors, input.id);
      const pin = generateDonorPin();
      const pinHash = hashDonorPin(pin);

      const updated = await w.update(tables.donors, existing.id, {
        pinHash,
        pinFailedAttempts: 0,
        pinLockedUntil: null,
        updatedAt: new Date(),
      });
      if (!updated) throw new DonorError('NOT_FOUND');

      await audit(w, ctx, {
        action: 'donor.pin.reset',
        entityType: 'donor',
        entityId: existing.id,
        before: { hasPin: Boolean(existing.pinHash), pinFailedAttempts: existing.pinFailedAttempts },
        after: { pinReset: true },
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });

      return {
        donorId: existing.id,
        donorCode: existing.donorCode,
        pin,
      };
    });

    return { ok: true, data };
  } catch (err) {
    return mapDonorError(err);
  }
}

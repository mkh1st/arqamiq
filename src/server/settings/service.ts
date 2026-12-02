import type { ZodError } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { audit } from '@/server/audit';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { decryptSecretJson, encryptSecretJson } from '@/server/payments/crypto';
import { bkashProviderConfigSchema, readBkashMerchantMeta } from '@/server/payments/bkash';
import { LedgerError, mapLedgerError, type ActionErr, type ActionResult, type LedgerErrorCode } from '@/server/ledger/errors';
import {
  createFundSchema,
  createHeadSchema,
  createPaymentMethodSchema,
  createSubtypeSchema,
  toggleActiveSchema,
  updateFundSchema,
  updateHeadSchema,
  updatePaymentMethodSchema,
  updateSubtypeSchema,
} from './schemas';

export const SETTINGS_EXTRA_ERROR_CODES = ['DUPLICATE_CODE', 'LAST_ACTIVE_FUND', 'LAST_ACTIVE_PAYMENT_METHOD'] as const;
export type SettingsErrorCode = LedgerErrorCode | (typeof SETTINGS_EXTRA_ERROR_CODES)[number];

export class SettingsError extends Error {
  constructor(
    public readonly code: SettingsErrorCode,
    public readonly fieldErrors?: Record<string, string[]>,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'SettingsError';
  }
}

export interface AuditRequestMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface FundSettingsDto {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isDefault: boolean;
  isSystem: boolean;
  isRestricted: boolean;
  isActive: boolean;
  sortOrder: number;
  restrictionLocked: boolean;
}

export interface SubtypeSettingsDto {
  id: string;
  headId: string;
  code: string;
  name: string;
  nameBn: string | null;
  isActive: boolean;
  sortOrder: number;
}

export interface HeadSettingsDto {
  id: string;
  kind: 'income' | 'expense';
  code: string;
  name: string;
  nameBn: string | null;
  scope: 'global' | 'fund';
  allowedFundIds: string[];
  isActive: boolean;
  sortOrder: number;
  subtypes: SubtypeSettingsDto[];
}

export interface PaymentMethodSettingsDto {
  id: string;
  type: 'cash' | 'bank' | 'bkash' | 'nagad' | 'bangla_qr';
  label: string;
  accountNumber: string | null;
  isActive: boolean;
  hasBkashMerchant: boolean;
  bkashCheckoutEnabled: boolean;
  bkashSandbox: boolean;
  donorTransferEnabled: boolean;
}

export interface MasterDataDto {
  writable: boolean;
  funds: FundSettingsDto[];
  heads: HeadSettingsDto[];
  paymentMethods: PaymentMethodSettingsDto[];
}

function zodFieldErrors(err: ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '_root';
    out[key] = out[key] ?? [];
    out[key]!.push(issue.message);
  }
  return out;
}

function parseOrThrow<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: ZodError } }, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new SettingsError('INVALID_INPUT', zodFieldErrors(parsed.error));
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

export function mapSettingsError(err: unknown): ActionErr<SettingsErrorCode> {
  if (err instanceof SettingsError) {
    return err.fieldErrors ? { ok: false, code: err.code, fieldErrors: err.fieldErrors } : { ok: false, code: err.code };
  }
  for (const msg of collectErrorMessages(err)) {
    if (
      msg.includes('funds_tenant_code_uq') ||
      msg.includes('heads_tenant_code_uq') ||
      msg.includes('subtypes_head_code_uq') ||
      (msg.includes('UNIQUE constraint failed') &&
        (msg.includes('funds.tenant_id') || msg.includes('heads.tenant_id') || msg.includes('head_subtypes.head_id')))
    ) {
      return { ok: false, code: 'DUPLICATE_CODE' };
    }
  }
  return mapLedgerError(err);
}

const fundAudit = (f: typeof tables.funds.$inferSelect) => ({
  id: f.id,
  code: f.code,
  name: f.name,
  nameBn: f.nameBn,
  isDefault: f.isDefault,
  isRestricted: f.isRestricted,
  isActive: f.isActive,
  sortOrder: f.sortOrder,
});

const headAudit = (h: typeof tables.heads.$inferSelect, allowedFundIds: readonly string[]) => ({
  id: h.id,
  kind: h.kind,
  code: h.code,
  name: h.name,
  nameBn: h.nameBn,
  scope: h.scope,
  allowedFundIds: [...allowedFundIds],
  isActive: h.isActive,
  sortOrder: h.sortOrder,
});

const subtypeAudit = (s: typeof tables.headSubtypes.$inferSelect) => ({
  id: s.id,
  headId: s.headId,
  code: s.code,
  name: s.name,
  nameBn: s.nameBn,
  isActive: s.isActive,
  sortOrder: s.sortOrder,
});

// Explicitly excludes configEncrypted so secrets never enter DTOs or audit logs.
const paymentMethodAudit = (pm: typeof tables.paymentMethods.$inferSelect) => {
  const meta = pm.type === 'bkash' ? readBkashMerchantMeta(pm.configEncrypted) : { hasMerchant: false, checkoutEnabled: false, sandbox: true };
  return {
    id: pm.id,
    type: pm.type,
    label: pm.label,
    accountNumber: pm.accountNumber,
    isActive: pm.isActive,
    hasBkashMerchant: meta.hasMerchant,
    bkashCheckoutEnabled: meta.checkoutEnabled,
    donorTransferEnabled: pm.donorTransferEnabled,
  };
};

const toFundDto = (f: typeof tables.funds.$inferSelect, lockedSet: ReadonlySet<string>): FundSettingsDto => ({
  id: f.id,
  code: f.code,
  name: f.name,
  nameBn: f.nameBn,
  isDefault: f.isDefault,
  isSystem: f.isSystem,
  isRestricted: f.isRestricted,
  isActive: f.isActive,
  sortOrder: f.sortOrder,
  restrictionLocked: lockedSet.has(f.id),
});

const toSubtypeDto = (s: typeof tables.headSubtypes.$inferSelect): SubtypeSettingsDto => ({
  id: s.id,
  headId: s.headId,
  code: s.code,
  name: s.name,
  nameBn: s.nameBn,
  isActive: s.isActive,
  sortOrder: s.sortOrder,
});

const toPaymentMethodDto = (pm: typeof tables.paymentMethods.$inferSelect): PaymentMethodSettingsDto => {
  const meta = pm.type === 'bkash' ? readBkashMerchantMeta(pm.configEncrypted) : { hasMerchant: false, checkoutEnabled: false, sandbox: true };
  return {
    id: pm.id,
    type: pm.type,
    label: pm.label,
    accountNumber: pm.accountNumber,
    isActive: pm.isActive,
    hasBkashMerchant: meta.hasMerchant,
    bkashCheckoutEnabled: meta.checkoutEnabled,
    bkashSandbox: meta.sandbox,
    donorTransferEnabled: pm.donorTransferEnabled,
  };
};

export async function getMasterData(ctx: Ctx, deps: TenantDbDeps): Promise<MasterDataDto> {
  requireCan(ctx, 'fund.manage');
  const tdb = createTenantDb(ctx, deps);

  const [rawFunds, rawHeads, rawHeadFunds, rawSubtypes, rawPms, lockedIds] = await Promise.all([
    tdb.select(tables.funds),
    tdb.select(tables.heads),
    tdb.select(tables.headFunds),
    tdb.select(tables.headSubtypes),
    tdb.select(tables.paymentMethods),
    tdb.lockedFundIds(),
  ]);

  const lockedSet = new Set(lockedIds);

  const headFundMap = new Map<string, string[]>();
  for (const hf of rawHeadFunds) {
    const arr = headFundMap.get(hf.headId) ?? [];
    arr.push(hf.fundId);
    headFundMap.set(hf.headId, arr);
  }

  const subtypeMap = new Map<string, SubtypeSettingsDto[]>();
  for (const s of rawSubtypes) {
    const arr = subtypeMap.get(s.headId) ?? [];
    arr.push(toSubtypeDto(s));
    subtypeMap.set(s.headId, arr);
  }
  for (const list of subtypeMap.values()) {
    list.sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
  }

  const funds: FundSettingsDto[] = rawFunds
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || Number(b.isDefault) - Number(a.isDefault) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((f) => toFundDto(f, lockedSet));

  const heads: HeadSettingsDto[] = rawHeads
    .filter((h) => !h.isSystem)
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((h) => ({
      id: h.id,
      kind: h.kind,
      code: h.code,
      name: h.name,
      nameBn: h.nameBn,
      scope: h.scope,
      allowedFundIds: headFundMap.get(h.id) ?? [],
      isActive: h.isActive,
      sortOrder: h.sortOrder,
      subtypes: subtypeMap.get(h.id) ?? [],
    }));

  const paymentMethods: PaymentMethodSettingsDto[] = rawPms
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || Number(b.type === 'cash') - Number(a.type === 'cash') || a.createdAt.getTime() - b.createdAt.getTime())
    .map(toPaymentMethodDto);

  return {
    writable: ctx.writable,
    funds,
    heads,
    paymentMethods,
  };
}

export async function createFund(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<FundSettingsDto, SettingsErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(createFundSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const created = await tdb.write(async (w) => {
      const row = await w.insert(tables.funds, {
        code: input.code,
        name: input.name,
        nameBn: input.nameBn,
        isDefault: false,
        isSystem: false,
        isRestricted: input.isRestricted,
        allowOverdraft: false,
        isActive: true,
        sortOrder: input.sortOrder,
      });
      await audit(w, ctx, {
        action: 'fund.create',
        entityType: 'fund',
        entityId: row.id,
        after: fundAudit(row),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return row;
    });

    return { ok: true, data: toFundDto(created, new Set()) };
  } catch (err) {
    return mapSettingsError(err);
  }
}

export async function updateFund(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<FundSettingsDto, SettingsErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(updateFundSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const result = await tdb.write(async (w) => {
      const before = await w.require(tables.funds, input.id);
      const updated = await w.update(tables.funds, input.id, {
        name: input.name,
        nameBn: input.nameBn,
        isRestricted: input.isRestricted,
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      });
      if (!updated) throw new SettingsError('NOT_FOUND');
      await audit(w, ctx, {
        action: 'fund.update',
        entityType: 'fund',
        entityId: updated.id,
        before: fundAudit(before),
        after: fundAudit(updated),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      const locked = await w.lockedFundIds();
      return { updated, locked };
    });

    return { ok: true, data: toFundDto(result.updated, new Set(result.locked)) };
  } catch (err) {
    return mapSettingsError(err);
  }
}

export async function toggleFundActive(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<FundSettingsDto, SettingsErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(toggleActiveSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const result = await tdb.write(async (w) => {
      const before = await w.require(tables.funds, input.id);
      if (!input.isActive && before.isActive) {
        const all = await w.select(tables.funds);
        const hasOtherActive = all.some((f) => f.id !== before.id && f.isActive);
        if (!hasOtherActive) throw new SettingsError('LAST_ACTIVE_FUND');
      }
      const updated = await w.update(tables.funds, input.id, { isActive: input.isActive });
      if (!updated) throw new SettingsError('NOT_FOUND');
      await audit(w, ctx, {
        action: input.isActive ? 'fund.activate' : 'fund.deactivate',
        entityType: 'fund',
        entityId: updated.id,
        before: fundAudit(before),
        after: fundAudit(updated),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      const locked = await w.lockedFundIds();
      return { updated, locked };
    });

    return { ok: true, data: toFundDto(result.updated, new Set(result.locked)) };
  } catch (err) {
    return mapSettingsError(err);
  }
}

export async function createHead(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<HeadSettingsDto, SettingsErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(createHeadSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const uniqueFundIds = input.scope === 'fund' ? [...new Set(input.fundIds)] : [];

    const created = await tdb.write(async (w) => {
      for (const fid of uniqueFundIds) {
        await w.require(tables.funds, fid);
      }
      const row = await w.insert(tables.heads, {
        kind: input.kind,
        code: input.code,
        name: input.name,
        nameBn: input.nameBn,
        scope: input.scope,
        isSystem: false,
        isActive: true,
        sortOrder: input.sortOrder,
      });
      if (uniqueFundIds.length > 0) {
        await w.syncHeadFunds(row.id, uniqueFundIds);
      }
      await audit(w, ctx, {
        action: 'head.create',
        entityType: 'head',
        entityId: row.id,
        after: headAudit(row, uniqueFundIds),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return row;
    });

    return {
      ok: true,
      data: {
        id: created.id,
        kind: created.kind,
        code: created.code,
        name: created.name,
        nameBn: created.nameBn,
        scope: created.scope,
        allowedFundIds: uniqueFundIds,
        isActive: created.isActive,
        sortOrder: created.sortOrder,
        subtypes: [],
      },
    };
  } catch (err) {
    return mapSettingsError(err);
  }
}

export async function updateHead(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<HeadSettingsDto, SettingsErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(updateHeadSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const uniqueFundIds = input.scope === 'fund' ? [...new Set(input.fundIds)] : [];

    const result = await tdb.write(async (w) => {
      const before = await w.require(tables.heads, input.id);
      if (before.isSystem) throw new LedgerError('SYSTEM_HEAD_FORBIDDEN');
      for (const fid of uniqueFundIds) {
        await w.require(tables.funds, fid);
      }
      const allHeadFunds = await w.select(tables.headFunds);
      const beforeFundIds = allHeadFunds.filter((hf) => hf.headId === before.id).map((hf) => hf.fundId);

      const updated = await w.update(tables.heads, input.id, {
        name: input.name,
        nameBn: input.nameBn,
        scope: input.scope,
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      });
      if (!updated) throw new SettingsError('NOT_FOUND');

      await w.syncHeadFunds(updated.id, uniqueFundIds);

      await audit(w, ctx, {
        action: 'head.update',
        entityType: 'head',
        entityId: updated.id,
        before: headAudit(before, beforeFundIds),
        after: headAudit(updated, uniqueFundIds),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      const allSubtypes = await w.select(tables.headSubtypes);
      const subtypes = allSubtypes
        .filter((s) => s.headId === updated.id)
        .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
        .map(toSubtypeDto);

      return { updated, subtypes };
    });

    return {
      ok: true,
      data: {
        id: result.updated.id,
        kind: result.updated.kind,
        code: result.updated.code,
        name: result.updated.name,
        nameBn: result.updated.nameBn,
        scope: result.updated.scope,
        allowedFundIds: uniqueFundIds,
        isActive: result.updated.isActive,
        sortOrder: result.updated.sortOrder,
        subtypes: result.subtypes,
      },
    };
  } catch (err) {
    return mapSettingsError(err);
  }
}

export async function toggleHeadActive(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<HeadSettingsDto, SettingsErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(toggleActiveSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const result = await tdb.write(async (w) => {
      const before = await w.require(tables.heads, input.id);
      if (before.isSystem) throw new LedgerError('SYSTEM_HEAD_FORBIDDEN');
      const allHeadFunds = await w.select(tables.headFunds);
      const allowedFundIds = allHeadFunds.filter((hf) => hf.headId === before.id).map((hf) => hf.fundId);

      const updated = await w.update(tables.heads, input.id, { isActive: input.isActive });
      if (!updated) throw new SettingsError('NOT_FOUND');

      await audit(w, ctx, {
        action: input.isActive ? 'head.activate' : 'head.deactivate',
        entityType: 'head',
        entityId: updated.id,
        before: headAudit(before, allowedFundIds),
        after: headAudit(updated, allowedFundIds),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      const allSubtypes = await w.select(tables.headSubtypes);
      const subtypes = allSubtypes
        .filter((s) => s.headId === updated.id)
        .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
        .map(toSubtypeDto);

      return { updated, allowedFundIds, subtypes };
    });

    return {
      ok: true,
      data: {
        id: result.updated.id,
        kind: result.updated.kind,
        code: result.updated.code,
        name: result.updated.name,
        nameBn: result.updated.nameBn,
        scope: result.updated.scope,
        allowedFundIds: result.allowedFundIds,
        isActive: result.updated.isActive,
        sortOrder: result.updated.sortOrder,
        subtypes: result.subtypes,
      },
    };
  } catch (err) {
    return mapSettingsError(err);
  }
}

export async function createSubtype(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<SubtypeSettingsDto, SettingsErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(createSubtypeSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const created = await tdb.write(async (w) => {
      const parentHead = await w.require(tables.heads, input.headId);
      if (parentHead.isSystem) throw new LedgerError('SYSTEM_HEAD_FORBIDDEN');
      const row = await w.insert(tables.headSubtypes, {
        headId: parentHead.id,
        code: input.code,
        name: input.name,
        nameBn: input.nameBn,
        isActive: true,
        sortOrder: input.sortOrder,
      });
      await audit(w, ctx, {
        action: 'subtype.create',
        entityType: 'head_subtype',
        entityId: row.id,
        after: subtypeAudit(row),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return row;
    });

    return { ok: true, data: toSubtypeDto(created) };
  } catch (err) {
    return mapSettingsError(err);
  }
}

export async function updateSubtype(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<SubtypeSettingsDto, SettingsErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(updateSubtypeSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const updated = await tdb.write(async (w) => {
      const before = await w.require(tables.headSubtypes, input.id);
      const parentHead = await w.require(tables.heads, before.headId);
      if (parentHead.isSystem) throw new LedgerError('SYSTEM_HEAD_FORBIDDEN');
      const row = await w.update(tables.headSubtypes, input.id, {
        name: input.name,
        nameBn: input.nameBn,
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      });
      if (!row) throw new SettingsError('NOT_FOUND');
      await audit(w, ctx, {
        action: 'subtype.update',
        entityType: 'head_subtype',
        entityId: row.id,
        before: subtypeAudit(before),
        after: subtypeAudit(row),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return row;
    });

    return { ok: true, data: toSubtypeDto(updated) };
  } catch (err) {
    return mapSettingsError(err);
  }
}

export async function toggleSubtypeActive(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<SubtypeSettingsDto, SettingsErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(toggleActiveSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const updated = await tdb.write(async (w) => {
      const before = await w.require(tables.headSubtypes, input.id);
      const parentHead = await w.require(tables.heads, before.headId);
      if (parentHead.isSystem) throw new LedgerError('SYSTEM_HEAD_FORBIDDEN');
      const row = await w.update(tables.headSubtypes, input.id, { isActive: input.isActive });
      if (!row) throw new SettingsError('NOT_FOUND');
      await audit(w, ctx, {
        action: input.isActive ? 'subtype.activate' : 'subtype.deactivate',
        entityType: 'head_subtype',
        entityId: row.id,
        before: subtypeAudit(before),
        after: subtypeAudit(row),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return row;
    });

    return { ok: true, data: toSubtypeDto(updated) };
  } catch (err) {
    return mapSettingsError(err);
  }
}

export async function createPaymentMethod(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<PaymentMethodSettingsDto, SettingsErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(createPaymentMethodSchema, rawInput);
    if (input.bkashMerchant && input.type !== 'bkash') throw new SettingsError('INVALID_INPUT');
    if (input.bkashCheckoutEnabled && (input.type !== 'bkash' || !input.bkashMerchant)) {
      throw new SettingsError('INVALID_INPUT');
    }
    if (input.donorTransferEnabled && (!input.accountNumber || !['bank', 'bkash'].includes(input.type))) {
      throw new SettingsError('INVALID_INPUT');
    }
    const configEncrypted = input.bkashMerchant
      ? encryptSecretJson({ ...input.bkashMerchant, checkoutEnabled: Boolean(input.bkashCheckoutEnabled) })
      : undefined;
    const tdb = createTenantDb(ctx, deps);

    const created = await tdb.write(async (w) => {
      const row = await w.insert(tables.paymentMethods, {
        type: input.type,
        label: input.label,
        accountNumber: input.accountNumber,
        isActive: true,
        configEncrypted,
        donorTransferEnabled: input.donorTransferEnabled,
      });
      await audit(w, ctx, {
        action: 'payment_method.create',
        entityType: 'payment_method',
        entityId: row.id,
        after: paymentMethodAudit(row),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return row;
    });

    return { ok: true, data: toPaymentMethodDto(created) };
  } catch (err) {
    return mapSettingsError(err);
  }
}

export async function updatePaymentMethod(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<PaymentMethodSettingsDto, SettingsErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(updatePaymentMethodSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const updated = await tdb.write(async (w) => {
      const before = await w.require(tables.paymentMethods, input.id);
      if (input.bkashMerchant && before.type !== 'bkash') throw new SettingsError('INVALID_INPUT');
      if (input.bkashCheckoutEnabled !== undefined && before.type !== 'bkash') {
        throw new SettingsError('INVALID_INPUT');
      }
      const donorTransferEnabled = input.donorTransferEnabled ?? before.donorTransferEnabled;
      if (donorTransferEnabled && (!input.accountNumber || !['bank', 'bkash'].includes(before.type))) {
        throw new SettingsError('INVALID_INPUT');
      }
      let configEncrypted: string | undefined;
      if (input.bkashMerchant) {
        const checkoutEnabled =
          input.bkashCheckoutEnabled ?? readBkashMerchantMeta(before.configEncrypted).checkoutEnabled;
        configEncrypted = encryptSecretJson({ ...input.bkashMerchant, checkoutEnabled });
      } else if (input.bkashCheckoutEnabled !== undefined) {
        if (!before.configEncrypted) {
          if (input.bkashCheckoutEnabled) throw new SettingsError('INVALID_INPUT');
        } else {
          let existingConfig;
          try {
            const parsedConfig = bkashProviderConfigSchema.safeParse(decryptSecretJson(before.configEncrypted));
            if (!parsedConfig.success) throw new SettingsError('INVALID_INPUT');
            existingConfig = parsedConfig.data;
          } catch (err) {
            if (err instanceof SettingsError) throw err;
            throw new SettingsError('INVALID_INPUT');
          }
          if (
            input.bkashCheckoutEnabled &&
            !(existingConfig.appKey && existingConfig.appSecret && existingConfig.username && existingConfig.password)
          ) {
            throw new SettingsError('INVALID_INPUT');
          }
          configEncrypted = encryptSecretJson({
            ...existingConfig,
            checkoutEnabled: input.bkashCheckoutEnabled,
          });
        }
      }
      const row = await w.update(tables.paymentMethods, input.id, {
        label: input.label,
        accountNumber: input.accountNumber,
        ...(configEncrypted !== undefined ? { configEncrypted } : {}),
        donorTransferEnabled,
      });
      if (!row) throw new SettingsError('NOT_FOUND');
      await audit(w, ctx, {
        action: 'payment_method.update',
        entityType: 'payment_method',
        entityId: row.id,
        before: paymentMethodAudit(before),
        after: paymentMethodAudit(row),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return row;
    });

    return { ok: true, data: toPaymentMethodDto(updated) };
  } catch (err) {
    return mapSettingsError(err);
  }
}

export async function togglePaymentMethodActive(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<PaymentMethodSettingsDto, SettingsErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(toggleActiveSchema, rawInput);
    const tdb = createTenantDb(ctx, deps);

    const updated = await tdb.write(async (w) => {
      const before = await w.require(tables.paymentMethods, input.id);
      if (!input.isActive && before.isActive) {
        const all = await w.select(tables.paymentMethods);
        const hasOtherActive = all.some((pm) => pm.id !== before.id && pm.isActive);
        if (!hasOtherActive) throw new SettingsError('LAST_ACTIVE_PAYMENT_METHOD');
      }
      const row = await w.update(tables.paymentMethods, input.id, { isActive: input.isActive });
      if (!row) throw new SettingsError('NOT_FOUND');
      await audit(w, ctx, {
        action: input.isActive ? 'payment_method.activate' : 'payment_method.deactivate',
        entityType: 'payment_method',
        entityId: row.id,
        before: paymentMethodAudit(before),
        after: paymentMethodAudit(row),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return row;
    });

    return { ok: true, data: toPaymentMethodDto(updated) };
  } catch (err) {
    return mapSettingsError(err);
  }
}

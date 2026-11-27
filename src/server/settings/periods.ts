import { z, type ZodError } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { todayDhaka } from '@/lib/date';
import { trimText } from '@/lib/text';
import { audit } from '@/server/audit';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult, type LedgerErrorCode } from '@/server/ledger/errors';
import { DEFAULT_BACKDATE_DAYS } from '@/server/ledger/post';
import type { AuditRequestMeta } from './service';

const LIQUID_TYPES = new Set(['asset_cash', 'asset_bank', 'asset_mobile']);

const requiredId = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1 && v.length <= 64, 'required');

const reasonSchema = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 5, 'reasonTooShort')
  .refine((v) => v.length <= 300, 'tooLong');

const overdraftSchema = z.object({
  fundId: requiredId,
  allowOverdraft: z.boolean(),
  reason: reasonSchema,
});

const backdateSchema = z.object({
  backdateDays: z.number().int().min(0, 'invalidRange').max(365, 'invalidRange'),
  reason: reasonSchema,
});

export interface ControlFundDto {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isActive: boolean;
  allowOverdraft: boolean;
  liquidBalance: number;
  hasEntries: boolean;
}

export interface ControlPeriodLockDto {
  period: string;
  lockedAt: string;
}

export interface ControlsSettingsDto {
  writable: boolean;
  today: string;
  backdateDays: number;
  periodLocks: ControlPeriodLockDto[];
  funds: ControlFundDto[];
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

export async function getControlsSettingsData(
  ctx: Ctx,
  deps: TenantDbDeps,
  now: Date = new Date(),
): Promise<ControlsSettingsDto> {
  requireCan(ctx, 'period.manage');
  const tdb = createTenantDb(ctx, deps);

  const [meta, rawFunds, rawAccounts, rawLocks, rawLines, rawHeaders] = await Promise.all([
    tdb.tenantMeta(),
    tdb.select(tables.funds),
    tdb.select(tables.ledgerAccounts),
    tdb.select(tables.periodLocks),
    tdb.select(tables.journalLines),
    tdb.select(tables.journalEntries),
  ]);

  const liquidByFund = new Map<string, number>();
  for (const acc of rawAccounts) {
    if (LIQUID_TYPES.has(acc.type)) {
      liquidByFund.set(acc.fundId, (liquidByFund.get(acc.fundId) ?? 0) + acc.balance);
    }
  }

  const usedFunds = new Set<string>();
  for (const l of rawLines) usedFunds.add(l.fundId);
  for (const h of rawHeaders) {
    if (h.fundId) usedFunds.add(h.fundId);
  }

  const funds: ControlFundDto[] = rawFunds
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || Number(b.isDefault) - Number(a.isDefault) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((f) => ({
      id: f.id,
      code: f.code,
      name: f.name,
      nameBn: f.nameBn,
      isActive: f.isActive,
      allowOverdraft: f.allowOverdraft,
      liquidBalance: liquidByFund.get(f.id) ?? 0,
      hasEntries: usedFunds.has(f.id),
    }));

  const periodLocks: ControlPeriodLockDto[] = rawLocks
    .sort((a, b) => b.period.localeCompare(a.period))
    .map((pl) => ({ period: pl.period, lockedAt: pl.lockedAt.toISOString() }));

  const rawBackdate = meta.settings.backdateDays;
  const backdateDays =
    typeof rawBackdate === 'number' && Number.isSafeInteger(rawBackdate) && rawBackdate >= 0
      ? rawBackdate
      : DEFAULT_BACKDATE_DAYS;

  return {
    writable: ctx.writable,
    today: todayDhaka(now),
    backdateDays,
    periodLocks,
    funds,
  };
}

export async function toggleFundOverdraft(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<{ fundId: string; allowOverdraft: boolean }, LedgerErrorCode>> {
  const parsed = overdraftSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: zodFieldErrors(parsed.error) };
  }
  const { fundId, allowOverdraft, reason } = parsed.data;

  try {
    requireCan(ctx, 'period.manage');
    assertWritable(ctx);
    const tdb = createTenantDb(ctx, deps);

    const updated = await tdb.write(async (w) => {
      const before = await w.require(tables.funds, fundId);
      const row = await w.update(tables.funds, fundId, { allowOverdraft });
      if (!row) return null;

      await audit(w, ctx, {
        action: allowOverdraft ? 'fund.overdraft.enable' : 'fund.overdraft.disable',
        entityType: 'fund',
        entityId: row.id,
        before: { allowOverdraft: before.allowOverdraft },
        after: { allowOverdraft: row.allowOverdraft, reason },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return row;
    });

    if (!updated) return { ok: false, code: 'NOT_FOUND' };
    return { ok: true, data: { fundId: updated.id, allowOverdraft: updated.allowOverdraft } };
  } catch (err) {
    return mapLedgerError(err);
  }
}

export async function updateBackdateDays(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditRequestMeta = {},
): Promise<ActionResult<{ backdateDays: number }, LedgerErrorCode>> {
  const parsed = backdateSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: zodFieldErrors(parsed.error) };
  }
  const { backdateDays, reason } = parsed.data;

  try {
    requireCan(ctx, 'period.manage');
    assertWritable(ctx);
    const tdb = createTenantDb(ctx, deps);

    await tdb.write(async (w) => {
      const beforeMeta = await w.tenantMeta();
      const beforeDays =
        typeof beforeMeta.settings.backdateDays === 'number'
          ? beforeMeta.settings.backdateDays
          : DEFAULT_BACKDATE_DAYS;

      await w.updateTenantSettings({ backdateDays });
      await audit(w, ctx, {
        action: 'settings.backdate.update',
        entityType: 'tenant',
        entityId: ctx.tenant.id,
        before: { backdateDays: beforeDays },
        after: { backdateDays, reason },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
    });

    return { ok: true, data: { backdateDays } };
  } catch (err) {
    return mapLedgerError(err);
  }
}

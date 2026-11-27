import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { audit } from '@/server/audit';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from './errors';
import { trimText } from './schemas';

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const lockPeriodSchema = z.object({
  period: z.string().transform(trimText).refine((v) => PERIOD_RE.test(v), 'invalidPeriod'),
});

const unlockPeriodSchema = z.object({
  period: z.string().transform(trimText).refine((v) => PERIOD_RE.test(v), 'invalidPeriod'),
  reason: z
    .string()
    .transform(trimText)
    .refine((v) => v.length >= 5, 'reasonTooShort')
    .refine((v) => v.length <= 300, 'tooLong'),
});

export interface PeriodLockDto {
  period: string;
  lockedAt: string;
}

export interface AuditMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
}

export async function lockPeriod(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditMeta = {},
): Promise<ActionResult<PeriodLockDto>> {
  const parsed = lockPeriodSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      fieldErrors: { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>,
    };
  }
  const { period } = parsed.data;

  try {
    requireCan(ctx, 'period.manage');
    assertWritable(ctx);
    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    const row = await tdb.write(async (w) => {
      const existing = await w.select(tables.periodLocks, eq(tables.periodLocks.period, period));
      if (existing.length > 0) throw new LedgerError('PERIOD_ALREADY_LOCKED');

      const inserted = await w.insert(tables.periodLocks, {
        period,
        lockedBy: ctx.user.id,
        lockedAt: new Date(),
      });
      await audit(w, ctx, {
        action: 'period.lock',
        entityType: 'period_lock',
        entityId: period,
        after: { period },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return inserted;
    });

    return { ok: true, data: { period: row.period, lockedAt: row.lockedAt.toISOString() } };
  } catch (err) {
    return mapLedgerError(err);
  }
}

export async function unlockPeriod(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: AuditMeta = {},
): Promise<ActionResult<{ period: string }>> {
  const parsed = unlockPeriodSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      fieldErrors: { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>,
    };
  }
  const { period, reason } = parsed.data;

  try {
    requireCan(ctx, 'period.manage');
    assertWritable(ctx);
    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    await tdb.write(async (w) => {
      const removed = await w.deletePeriodLock(period);
      if (!removed) throw new LedgerError('NOT_FOUND');

      await audit(w, ctx, {
        action: 'period.unlock',
        entityType: 'period_lock',
        entityId: period,
        before: { period },
        after: { period, reason },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
    });

    return { ok: true, data: { period } };
  } catch (err) {
    return mapLedgerError(err);
  }
}

'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult, type LedgerErrorCode } from '@/server/ledger/errors';
import { postOpeningBalance, type OpeningBalanceResultData } from '@/server/ledger/opening';
import { lockPeriod, unlockPeriod, type PeriodLockDto } from '@/server/ledger/periods';
import { toggleFundOverdraft, updateBackdateDays } from './periods';
import type { AuditRequestMeta } from './service';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

async function runControlMutation<T>(
  slug: string,
  actionName: string,
  fn: (ctx: Awaited<ReturnType<typeof getCtx>>, meta: AuditRequestMeta) => Promise<ActionResult<T, LedgerErrorCode>>,
): Promise<ActionResult<T, LedgerErrorCode>> {
  const ctx = await getCtx(slug);
  let result: ActionResult<T, LedgerErrorCode>;
  try {
    requireCan(ctx, 'period.manage');
    assertWritable(ctx);
    const hdrs = await headers();
    result = await fn(ctx, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: actionName,
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }

  if (result.ok) {
    const locale = await getLocale();
    revalidatePath(`/${locale}/t/${ctx.tenant.slug}`, 'layout');
  }
  return result;
}

export async function lockPeriodAction(slug: string, input: unknown): Promise<ActionResult<PeriodLockDto>> {
  return runControlMutation(slug, 'settings.period.lock', (ctx, meta) => {
    const { db, client } = getAuth();
    return lockPeriod(ctx, { db, client }, input, meta);
  });
}

export async function unlockPeriodAction(slug: string, input: unknown): Promise<ActionResult<{ period: string }>> {
  return runControlMutation(slug, 'settings.period.unlock', (ctx, meta) => {
    const { db, client } = getAuth();
    return unlockPeriod(ctx, { db, client }, input, meta);
  });
}

export async function toggleFundOverdraftAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<{ fundId: string; allowOverdraft: boolean }>> {
  return runControlMutation(slug, 'settings.fund.overdraft', (ctx, meta) => {
    const { db, client } = getAuth();
    return toggleFundOverdraft(ctx, { db, client }, input, meta);
  });
}

export async function postOpeningBalanceAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<OpeningBalanceResultData>> {
  return runControlMutation(slug, 'settings.openingBalance.post', (ctx, meta) => {
    const { db, client } = getAuth();
    return postOpeningBalance(ctx, { db, client }, input, meta);
  });
}

export async function updateBackdateDaysAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<{ backdateDays: number }>> {
  return runControlMutation(slug, 'settings.backdate.update', (ctx, meta) => {
    const { db, client } = getAuth();
    return updateBackdateDays(ctx, { db, client }, input, meta);
  });
}

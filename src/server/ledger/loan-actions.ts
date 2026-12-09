'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import type { Ctx } from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult } from './errors';
import {
  collectLoan,
  giveLoan,
  receiveLoan,
  repayLoan,
  type OpenLoanResultData,
  type SettleLoanPaymentResultData,
} from './loan';
import type { LedgerDeps, PostEntryOpts } from './post';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

async function runLoanAction<T extends { replay: boolean }>(
  ctx: Ctx,
  actionName: string,
  fn: (ctx: Ctx, deps: LedgerDeps, input: unknown, opts: PostEntryOpts) => Promise<ActionResult<T>>,
  input: unknown,
): Promise<ActionResult<T>> {
  let result: ActionResult<T>;
  try {
    requireCan(ctx, 'entry.expense');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    result = await fn(ctx, { db, client }, input, {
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

  if (result.ok && !result.data.replay) {
    const locale = await getLocale();
    revalidatePath(`/${locale}/t/${ctx.tenant.slug}`, 'layout');
  }
  return result;
}

/**
 * Server Action wrapper for borrowing a loan (`loan_receive`).
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function receiveLoanAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<OpenLoanResultData>> {
  const ctx = await getCtx(slug);
  return runLoanAction(ctx, 'loan.receive.action', receiveLoan, input);
}

/**
 * Server Action wrapper for repaying borrowed loan principal (`loan_repay`).
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function repayLoanAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<SettleLoanPaymentResultData>> {
  const ctx = await getCtx(slug);
  return runLoanAction(ctx, 'loan.repay.action', repayLoan, input);
}

/**
 * Server Action wrapper for lending money (`loan_give`).
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function giveLoanAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<OpenLoanResultData>> {
  const ctx = await getCtx(slug);
  return runLoanAction(ctx, 'loan.give.action', giveLoan, input);
}

/**
 * Server Action wrapper for collecting lent loan principal (`loan_collect`).
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function collectLoanAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<SettleLoanPaymentResultData>> {
  const ctx = await getCtx(slug);
  return runLoanAction(ctx, 'loan.collect.action', collectLoan, input);
}

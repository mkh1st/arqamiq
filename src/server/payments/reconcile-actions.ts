'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireCan, requireHasCapability } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult } from '@/server/ledger/errors';
import { confirmBkashPayment, type ConfirmBkashPaymentResultData } from './bkash';
import { reviewDonorPaymentReport } from './donor-reports';
import {
  getPendingPaymentSlipUrl,
  reconcilePaymentIntent,
  rejectPendingPaymentIntent,
  submitManualPaymentIntent,
  type PendingSlipUrlData,
  type ReconcilePaymentResultData,
  type RejectPaymentResultData,
  type SubmitManualPaymentResultData,
} from './reconcile';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

export async function reviewDonorTransferAction(slug: string, input: unknown) {
  const ctx = await getCtx(slug);
  try {
    requireCan(ctx, 'donor.manage');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const result = await reviewDonorPaymentReport(ctx, { db, client }, input);
    if (result.ok) {
      const locale = await getLocale();
      revalidatePath(`/${locale}/t/${ctx.tenant.slug}`, 'layout');
      revalidatePath('/[locale]/d', 'page');
    }
    return result;
  } catch (err) {
    return mapLedgerError(err);
  }
}

export async function submitManualPaymentAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<SubmitManualPaymentResultData>> {
  const ctx = await getCtx(slug);
  let result: ActionResult<SubmitManualPaymentResultData>;
  try {
    requireHasCapability(ctx, 'entry.income');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    result = await submitManualPaymentIntent(ctx, { db, client }, input, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'payment_intent.submit.action',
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

export async function reconcilePaymentAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<ReconcilePaymentResultData>> {
  const ctx = await getCtx(slug);
  let result: ActionResult<ReconcilePaymentResultData>;
  try {
    requireCan(ctx, 'donor.manage');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    result = await reconcilePaymentIntent(ctx, { db, client }, input, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'payment_intent.reconcile.action',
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

export async function rejectPaymentAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<RejectPaymentResultData>> {
  const ctx = await getCtx(slug);
  let result: ActionResult<RejectPaymentResultData>;
  try {
    requireCan(ctx, 'donor.manage');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    result = await rejectPendingPaymentIntent(ctx, { db, client }, input, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'payment_intent.reject.action',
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

export async function getPaymentSlipUrlAction(
  slug: string,
  intentId: string,
): Promise<ActionResult<PendingSlipUrlData>> {
  const ctx = await getCtx(slug);
  try {
    requireCan(ctx, 'donor.manage');
    const { db, client } = getAuth();
    return await getPendingPaymentSlipUrl(ctx, { db, client }, process.env, intentId);
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'payment_intent.slipUrl.action',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

export async function retryBkashPaymentAction(
  slug: string,
  intentId: string,
): Promise<ActionResult<ConfirmBkashPaymentResultData>> {
  const ctx = await getCtx(slug);
  let result: ActionResult<ConfirmBkashPaymentResultData>;
  try {
    requireCan(ctx, 'donor.manage');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    result = await confirmBkashPayment(
      { db, client },
      { intentId, ctx },
      {
        ipAddress: clientIp(hdrs),
        userAgent: hdrs.get('user-agent'),
      },
    );
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'payment_intent.bkashRetry.action',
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
    revalidatePath('/[locale]/d', 'page');
  }
  return result;
}

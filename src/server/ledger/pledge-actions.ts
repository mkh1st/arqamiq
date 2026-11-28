'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult } from './errors';
import {
  cancelPledge,
  createPledge,
  pausePledge,
  recordPledgePayment,
  resumePledge,
  updatePledgeAmount,
  type CreatePledgeResultData,
  type PledgeStatusChangeResultData,
  type RecordPledgePaymentResultData,
  type UpdatePledgeAmountResultData,
} from './pledge';
import type { PostEntryOpts } from './post';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

async function runPledgeMutation<T>(
  slug: string,
  actionName: string,
  fn: (ctx: Awaited<ReturnType<typeof getCtx>>, opts: PostEntryOpts) => Promise<ActionResult<T>>,
  shouldRevalidate: (data: T) => boolean = () => true,
): Promise<ActionResult<T>> {
  const ctx = await getCtx(slug);
  let result: ActionResult<T>;

  try {
    requireCan(ctx, 'donor.manage');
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

  if (result.ok && shouldRevalidate(result.data)) {
    const locale = await getLocale();
    revalidatePath(`/${locale}/t/${ctx.tenant.slug}`, 'layout');
  }
  return result;
}

export async function createPledgeAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<CreatePledgeResultData>> {
  return runPledgeMutation(slug, 'pledge.create.action', (ctx, opts) => {
    const { db, client } = getAuth();
    return createPledge(ctx, { db, client }, input, opts);
  });
}

export async function updatePledgeAmountAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<UpdatePledgeAmountResultData>> {
  return runPledgeMutation(slug, 'pledge.amount.update.action', (ctx, opts) => {
    const { db, client } = getAuth();
    return updatePledgeAmount(ctx, { db, client }, input, opts);
  });
}

export async function pausePledgeAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<PledgeStatusChangeResultData>> {
  return runPledgeMutation(slug, 'pledge.pause.action', (ctx, opts) => {
    const { db, client } = getAuth();
    return pausePledge(ctx, { db, client }, input, opts);
  });
}

export async function resumePledgeAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<PledgeStatusChangeResultData>> {
  return runPledgeMutation(slug, 'pledge.resume.action', (ctx, opts) => {
    const { db, client } = getAuth();
    return resumePledge(ctx, { db, client }, input, opts);
  });
}

export async function cancelPledgeAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<PledgeStatusChangeResultData>> {
  return runPledgeMutation(slug, 'pledge.cancel.action', (ctx, opts) => {
    const { db, client } = getAuth();
    return cancelPledge(ctx, { db, client }, input, opts);
  });
}

export async function recordPledgePaymentAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<RecordPledgePaymentResultData>> {
  return runPledgeMutation(
    slug,
    'pledge.payment.action',
    (ctx, opts) => {
      const { db, client } = getAuth();
      return recordPledgePayment(ctx, { db, client }, input, opts);
    },
    (data) => !data.replay,
  );
}

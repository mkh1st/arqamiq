'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { z } from 'zod';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { trimText } from '@/lib/text';
import { mapLedgerError, type ActionResult } from './errors';
import {
  approvePendingTransfer,
  cancelPendingTransfer,
  rejectPendingTransfer,
  requestOrPostTransfer,
  type ApproveTransferResultData,
  type CancelTransferResultData,
  type RejectTransferResultData,
  type RequestTransferResultData,
} from './transfers';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

const cancelInputSchema = z.object({
  transferId: z.string().transform(trimText).refine((v) => v.length >= 1 && v.length <= 64, 'required'),
  note: z
    .string()
    .transform((v) => {
      const t = trimText(v);
      return t.length === 0 ? null : t;
    })
    .refine((v) => v === null || v.length <= 300, 'tooLong')
    .nullish()
    .transform((v) => v ?? null),
});

async function runTransferMutation<T>(
  slug: string,
  actionName: string,
  fn: (
    ctx: Awaited<ReturnType<typeof getCtx>>,
    meta: { ipAddress: string | null; userAgent: string | null },
  ) => Promise<ActionResult<T>>,
): Promise<ActionResult<T>> {
  const ctx = await getCtx(slug);
  let result: ActionResult<T>;
  try {
    requireCan(ctx, 'transfer.manage');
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

export async function requestTransferAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<RequestTransferResultData>> {
  return runTransferMutation(slug, 'transfer.request.action', (ctx, meta) => {
    const { db, client } = getAuth();
    return requestOrPostTransfer(ctx, { db, client }, input, meta);
  });
}

export async function approveTransferAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<ApproveTransferResultData>> {
  return runTransferMutation(slug, 'transfer.approve.action', (ctx, meta) => {
    const { db, client } = getAuth();
    return approvePendingTransfer(ctx, { db, client }, input, meta);
  });
}

export async function rejectTransferAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<RejectTransferResultData>> {
  return runTransferMutation(slug, 'transfer.reject.action', (ctx, meta) => {
    const { db, client } = getAuth();
    return rejectPendingTransfer(ctx, { db, client }, input, meta);
  });
}

export async function cancelTransferAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<CancelTransferResultData>> {
  return runTransferMutation(slug, 'transfer.cancel.action', (ctx, meta) => {
    const parsed = cancelInputSchema.safeParse(
      typeof input === 'string' ? { transferId: input, note: null } : input,
    );
    if (!parsed.success) {
      return Promise.resolve({
        ok: false,
        code: 'INVALID_INPUT',
        fieldErrors: { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>,
      });
    }
    const { db, client } = getAuth();
    return cancelPendingTransfer(ctx, { db, client }, parsed.data.transferId, parsed.data.note, meta);
  });
}

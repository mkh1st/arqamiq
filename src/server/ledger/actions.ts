'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { AuthzError, assertWritable, can, hasCapability, requireCan, requireHasCapability } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult } from './errors';
import { postEntry, type PostEntryResultData } from './post';
import { rotateReceiptShareToken, type RotateReceiptShareTokenData } from './receipts';
import { reverseEntry, type ReverseEntryResultData } from './reverse';
import { listTransactions, type TransactionsPageDto } from './transactions';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

/**
 * Server Action wrapper for posting an income or expense entry.
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function postEntryAction(slug: string, input: unknown): Promise<ActionResult<PostEntryResultData>> {
  const ctx = await getCtx(slug);

  let result: ActionResult<PostEntryResultData>;
  try {
    if (!hasCapability(ctx, 'entry.income') && !can(ctx, 'entry.expense')) {
      throw new AuthzError('FORBIDDEN');
    }
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    result = await postEntry(ctx, { db, client }, input, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'entry.post.action',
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
 * Server Action wrapper for reversing a posted entry and voiding its receipt.
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function reverseEntryAction(slug: string, input: unknown): Promise<ActionResult<ReverseEntryResultData>> {
  const ctx = await getCtx(slug);

  let result: ActionResult<ReverseEntryResultData>;
  try {
    requireHasCapability(ctx, 'entry.reverse');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    result = await reverseEntry(ctx, { db, client }, input, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'entry.reverse.action',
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
 * Paginated transactions loader for infinite scroll / "আরো দেখুন" button on `/t/[slug]/transactions`.
 */
export async function loadMoreTransactionsAction(slug: string, rawFilter: unknown): Promise<ActionResult<TransactionsPageDto>> {
  const ctx = await getCtx(slug);
  try {
    if (!can(ctx, 'report.all') && !can(ctx, 'report.own')) {
      throw new AuthzError('FORBIDDEN');
    }
    const { db, client } = getAuth();
    return await listTransactions(ctx, { db, client }, rawFilter);
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'transactions.list.action',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/**
 * Rotates the public share link (`share_token`) for a receipt so old shared links stop working (CR08).
 */
export async function rotateReceiptShareTokenAction(
  slug: string,
  rawInput: unknown,
): Promise<ActionResult<RotateReceiptShareTokenData>> {
  const ctx = await getCtx(slug);
  let data: RotateReceiptShareTokenData;
  try {
    requireCan(ctx, 'receipt.rotate_link');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    data = await rotateReceiptShareToken(ctx, { db, client }, rawInput, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'receipt.share_token_rotated.action',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }

  const locale = await getLocale();
  revalidatePath(`/${locale}/t/${ctx.tenant.slug}/receipts/${data.receiptId}`, 'page');
  return { ok: true, data };
}

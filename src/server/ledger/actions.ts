'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireRole } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult } from './errors';
import { postEntry, type PostEntryResultData } from './post';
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
    requireRole(ctx, 'collector');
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
    requireRole(ctx, 'cashier');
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
    requireRole(ctx, 'collector');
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

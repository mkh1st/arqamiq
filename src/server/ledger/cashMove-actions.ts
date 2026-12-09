'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import {
  getBankMoveWorkspace,
  postCashMove,
  type BankMoveWorkspaceDto,
  type PostCashMoveResultData,
} from './cashMove';
import { mapLedgerError, type ActionResult } from './errors';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

/**
 * Server Action wrapper for posting an intra-fund cash/bank/mobile move (`cash_move`).
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function postCashMoveAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<PostCashMoveResultData>> {
  const ctx = await getCtx(slug);

  let result: ActionResult<PostCashMoveResultData>;
  try {
    requireCan(ctx, 'entry.expense');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    result = await postCashMove(ctx, { db, client }, input, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'cash_move.post.action',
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
 * Reloads the `/t/[slug]/bank` workspace snapshot after a move or reversal.
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function getBankMoveWorkspaceAction(slug: string): Promise<ActionResult<BankMoveWorkspaceDto>> {
  const ctx = await getCtx(slug);

  try {
    requireCan(ctx, 'entry.expense');
    const { db, client } = getAuth();
    const data = await getBankMoveWorkspace(ctx, { db, client });
    return { ok: true, data };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'cash_move.workspace.action',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

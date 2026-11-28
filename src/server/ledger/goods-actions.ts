'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireRole } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult } from './errors';
import {
  receiveGoods,
  storeGoodsItem,
  type ReceiveGoodsResultData,
  type StoreGoodsResultData,
} from './goods';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

/**
 * Server Action wrapper for receiving valued or unvalued in-kind goods.
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function receiveGoodsAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<ReceiveGoodsResultData>> {
  const ctx = await getCtx(slug);

  let result: ActionResult<ReceiveGoodsResultData>;
  try {
    requireRole(ctx, 'collector');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    result = await receiveGoods(ctx, { db, client }, input, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'goods.receive.action',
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
 * Server Action wrapper for recording a storage location movement on an inventory item.
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function storeGoodsItemAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<StoreGoodsResultData>> {
  const ctx = await getCtx(slug);

  let result: ActionResult<StoreGoodsResultData>;
  try {
    requireRole(ctx, 'cashier');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    result = await storeGoodsItem(ctx, { db, client }, input, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'goods.store.action',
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

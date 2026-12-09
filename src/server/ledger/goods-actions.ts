'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import type { Ctx } from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireCan, requireHasCapability, type Capability } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult } from './errors';
import {
  distributeGoodsItem,
  receiveGoods,
  sellGoodsItem,
  storeGoodsItem,
  writeOffGoodsItem,
  type DisposeGoodsResultData,
  type ReceiveGoodsResultData,
  type SellGoodsResultData,
  type StoreGoodsResultData,
} from './goods';
import type { LedgerDeps, PostEntryOpts } from './post';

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
    requireHasCapability(ctx, 'goods.receive');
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
    requireCan(ctx, 'goods.dispose');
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

async function runDisposalAction<T extends DisposeGoodsResultData>(
  ctx: Ctx,
  capability: Capability,
  actionName: string,
  fn: (ctx: Ctx, deps: LedgerDeps, input: unknown, opts: PostEntryOpts) => Promise<ActionResult<T>>,
  input: unknown,
): Promise<ActionResult<T>> {
  let result: ActionResult<T>;
  try {
    requireCan(ctx, capability);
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
 * Server Action wrapper for selling full or partial inventory goods.
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function sellGoodsAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<SellGoodsResultData>> {
  const ctx = await getCtx(slug);
  return runDisposalAction(ctx, 'goods.dispose', 'goods.sell.action', sellGoodsItem, input);
}

/**
 * Server Action wrapper for distributing full or partial inventory goods to beneficiaries.
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function distributeGoodsAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<DisposeGoodsResultData>> {
  const ctx = await getCtx(slug);
  return runDisposalAction(ctx, 'goods.dispose', 'goods.distribute.action', distributeGoodsItem, input);
}

/**
 * Server Action wrapper for writing off spoiled or lost inventory goods (`inst_admin` only).
 * `getCtx(slug)` runs outside `try/catch` so Next.js `redirect()` / `notFound()` propagate.
 */
export async function writeOffGoodsAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<DisposeGoodsResultData>> {
  const ctx = await getCtx(slug);
  return runDisposalAction(ctx, 'goods.writeoff', 'goods.writeoff.action', writeOffGoodsItem, input);
}

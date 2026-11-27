'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireCan, type Capability } from '@/server/auth/rbac';
import type { ActionResult } from '@/server/ledger/errors';
import {
  createDonor,
  listDonors,
  mapDonorError,
  resetDonorPin,
  toggleDonorActive,
  updateDonor,
  type AuditRequestMeta,
  type CreateDonorResultData,
  type DonorDto,
  type DonorErrorCode,
  type ResetDonorPinResultData,
} from './service';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

async function runDonorMutation<T>(
  slug: string,
  capability: Capability,
  actionName: string,
  fn: (ctx: Awaited<ReturnType<typeof getCtx>>, meta: AuditRequestMeta) => Promise<ActionResult<T, DonorErrorCode>>,
): Promise<ActionResult<T, DonorErrorCode>> {
  const ctx = await getCtx(slug);
  let result: ActionResult<T, DonorErrorCode>;

  try {
    requireCan(ctx, capability);
    assertWritable(ctx);
    const hdrs = await headers();
    result = await fn(ctx, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapDonorError(err);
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

export async function searchDonorsAction(
  slug: string,
  rawQuery?: unknown,
): Promise<ActionResult<DonorDto[], DonorErrorCode>> {
  const ctx = await getCtx(slug);
  try {
    requireCan(ctx, 'donor.quickadd');
    const { db, client } = getAuth();
    return await listDonors(ctx, { db, client }, rawQuery);
  } catch (err) {
    const mapped = mapDonorError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'donor.search.action',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

export async function createDonorAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<CreateDonorResultData, DonorErrorCode>> {
  return runDonorMutation(slug, 'donor.quickadd', 'donor.create.action', (ctx, meta) => {
    const { db, client } = getAuth();
    return createDonor(ctx, { db, client }, input, meta);
  });
}

export async function updateDonorAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<DonorDto, DonorErrorCode>> {
  return runDonorMutation(slug, 'donor.manage', 'donor.update.action', (ctx, meta) => {
    const { db, client } = getAuth();
    return updateDonor(ctx, { db, client }, input, meta);
  });
}

export async function toggleDonorActiveAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<DonorDto, DonorErrorCode>> {
  return runDonorMutation(slug, 'donor.manage', 'donor.toggleActive.action', (ctx, meta) => {
    const { db, client } = getAuth();
    return toggleDonorActive(ctx, { db, client }, input, meta);
  });
}

export async function resetDonorPinAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<ResetDonorPinResultData, DonorErrorCode>> {
  return runDonorMutation(slug, 'donor.pin.reset', 'donor.pin.reset.action', (ctx, meta) => {
    const { db, client } = getAuth();
    return resetDonorPin(ctx, { db, client }, input, meta);
  });
}

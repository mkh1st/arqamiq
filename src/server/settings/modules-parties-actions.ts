'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult, type LedgerErrorCode } from '@/server/ledger/errors';
import type { TenantModules } from '@/server/tenants/presets';
import {
  createParty,
  togglePartyActive,
  updateParty,
  updateTenantModules,
  type PartyDto,
} from './modules-parties';
import type { AuditRequestMeta } from './service';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

async function runModulesPartiesMutation<T>(
  slug: string,
  actionName: string,
  fn: (ctx: Awaited<ReturnType<typeof getCtx>>, meta: AuditRequestMeta) => Promise<ActionResult<T, LedgerErrorCode>>,
): Promise<ActionResult<T, LedgerErrorCode>> {
  const ctx = await getCtx(slug);
  let result: ActionResult<T, LedgerErrorCode>;
  try {
    requireCan(ctx, 'fund.manage');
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
    revalidatePath(`/${locale}`, 'layout');
    revalidatePath(`/${locale}/t/${ctx.tenant.slug}`, 'layout');
  }
  return result;
}

export async function updateTenantModulesAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<TenantModules, LedgerErrorCode>> {
  return runModulesPartiesMutation(slug, 'settings.modules.update', (ctx, meta) => {
    const { db, client } = getAuth();
    return updateTenantModules(ctx, { db, client }, input, meta);
  });
}

export async function createPartyAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<PartyDto, LedgerErrorCode>> {
  return runModulesPartiesMutation(slug, 'party.create', (ctx, meta) => {
    const { db, client } = getAuth();
    return createParty(ctx, { db, client }, input, meta);
  });
}

export async function updatePartyAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<PartyDto, LedgerErrorCode>> {
  return runModulesPartiesMutation(slug, 'party.update', (ctx, meta) => {
    const { db, client } = getAuth();
    return updateParty(ctx, { db, client }, input, meta);
  });
}

export async function togglePartyActiveAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<PartyDto, LedgerErrorCode>> {
  return runModulesPartiesMutation(slug, 'party.toggleActive', (ctx, meta) => {
    const { db, client } = getAuth();
    return togglePartyActive(ctx, { db, client }, input, meta);
  });
}

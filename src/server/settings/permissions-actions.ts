'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult, type LedgerErrorCode } from '@/server/ledger/errors';
import {
  resetRolePermissions,
  updateRolePermission,
  type RolePermissionsPageDataDto,
} from './permissions';
import type { AuditRequestMeta } from './service';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

async function runPermissionMutation(
  slug: string,
  actionName: string,
  fn: (ctx: Awaited<ReturnType<typeof getCtx>>, meta: AuditRequestMeta) => Promise<ActionResult<RolePermissionsPageDataDto, LedgerErrorCode>>,
): Promise<ActionResult<RolePermissionsPageDataDto, LedgerErrorCode>> {
  const ctx = await getCtx(slug);
  let result: ActionResult<RolePermissionsPageDataDto, LedgerErrorCode>;
  try {
    requireCan(ctx, 'user.manage');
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

export async function updateRolePermissionAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<RolePermissionsPageDataDto, LedgerErrorCode>> {
  return runPermissionMutation(slug, 'settings.role_permission.update', (ctx, meta) => {
    const { db, client } = getAuth();
    return updateRolePermission(ctx, { db, client }, input, meta);
  });
}

export async function resetRolePermissionsAction(
  slug: string,
): Promise<ActionResult<RolePermissionsPageDataDto, LedgerErrorCode>> {
  return runPermissionMutation(slug, 'settings.role_permission.reset', (ctx, meta) => {
    const { db, client } = getAuth();
    return resetRolePermissions(ctx, { db, client }, meta);
  });
}

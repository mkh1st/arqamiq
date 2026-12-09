'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import type { ActionResult } from '@/server/ledger/errors';
import { cancelPendingTransfer, type CancelTransferResultData } from '@/server/ledger/transfers';
import type { AuditRequestMeta } from './service';
import {
  addOrInviteMember,
  changeMemberRole,
  mapUserSettingsError,
  resetMemberPassword,
  setMemberActive,
  updateMemberHeadScopes,
  type AddMemberResultData,
  type MemberDto,
  type ResetPasswordResultData,
  type UserSettingsErrorCode,
} from './users';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

async function runUserMutation<T>(
  slug: string,
  actionName: string,
  fn: (ctx: Awaited<ReturnType<typeof getCtx>>, meta: AuditRequestMeta) => Promise<ActionResult<T, UserSettingsErrorCode>>,
  capability: 'user.manage' | 'transfer.manage' = 'user.manage',
): Promise<ActionResult<T, UserSettingsErrorCode>> {
  const ctx = await getCtx(slug);
  let result: ActionResult<T, UserSettingsErrorCode>;
  try {
    requireCan(ctx, capability);
    assertWritable(ctx);
    const hdrs = await headers();
    result = await fn(ctx, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapUserSettingsError(err);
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

export async function addMemberAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<AddMemberResultData, UserSettingsErrorCode>> {
  return runUserMutation(slug, 'settings.user.addOrInvite', (ctx, meta) => {
    const { auth, db, client } = getAuth();
    return addOrInviteMember(ctx, { auth, db, client, secret: String(auth.options.secret ?? '') }, input, meta);
  });
}

export async function changeMemberRoleAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<MemberDto, UserSettingsErrorCode>> {
  return runUserMutation(slug, 'settings.user.changeRole', (ctx, meta) => {
    const { db, client } = getAuth();
    return changeMemberRole(ctx, { db, client }, input, meta);
  });
}

export async function setMemberActiveAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<MemberDto, UserSettingsErrorCode>> {
  return runUserMutation(slug, 'settings.user.setActive', (ctx, meta) => {
    const { db, client } = getAuth();
    return setMemberActive(ctx, { db, client }, input, meta);
  });
}

export async function updateMemberHeadScopesAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<MemberDto, UserSettingsErrorCode>> {
  return runUserMutation(slug, 'settings.user.updateScopes', (ctx, meta) => {
    const { db, client } = getAuth();
    return updateMemberHeadScopes(ctx, { db, client }, input, meta);
  });
}

export async function resetMemberPasswordAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<ResetPasswordResultData, UserSettingsErrorCode>> {
  return runUserMutation(slug, 'settings.user.resetPassword', (ctx, meta) => {
    const { auth, db, client } = getAuth();
    return resetMemberPassword(ctx, { auth, db, client }, input, meta);
  });
}

export async function cancelPendingTransferAction(
  slug: string,
  transferId: string,
): Promise<ActionResult<CancelTransferResultData, UserSettingsErrorCode>> {
  return runUserMutation(
    slug,
    'settings.transfer.cancel',
    (ctx, meta) => {
      const { db, client } = getAuth();
      return cancelPendingTransfer(ctx, { db, client }, transferId, null, meta);
    },
    'transfer.manage',
  );
}

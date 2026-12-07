'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import type { PlatformSettingsDto } from '@/db/repo';
import { accessMeta } from '@/server/auth/impersonation-store';
import { AuthzError } from '@/server/auth/rbac';
import { platformSettingsSchema, resetInstAdminPasswordSchema, tenantStatusSchema } from './schemas';
import {
  resetAdminTenantAdminPassword,
  saveAdminPlatformSettings,
  setAdminTenantStatus,
} from './tenants';

export type TenantStatusResult = { ok: true } | { ok: false; code: 'invalid' | 'forbidden' | 'stale' | 'failed' };

export type AdminRecoveryResult =
  | { ok: true; tempPassword: string }
  | { ok: false; code: 'invalid' | 'forbidden' | 'notFound' | 'invalidPassword' | 'rateLimited' | 'failed' };

export type PlatformSettingsResult =
  | { ok: true; settings: PlatformSettingsDto }
  | { ok: false; code: 'invalid' | 'forbidden' | 'failed'; fieldErrors?: Record<string, string[]> };

export async function setAdminTenantStatusAction(_previous: TenantStatusResult | null, form: FormData): Promise<TenantStatusResult> {
  const input = tenantStatusSchema.safeParse({ id: form.get('id'), expected: form.get('expected') });
  if (!input.success) return { ok: false, code: 'invalid' };
  const { id, expected } = input.data;
  try {
    const changed = await setAdminTenantStatus(id, expected, expected === 'active' ? 'suspended' : 'active');
    if (!changed) return { ok: false, code: 'stale' };
    revalidatePath('/[locale]/admin', 'page');
    return { ok: true };
  } catch (error) {
    if (error instanceof AuthzError) return { ok: false, code: 'forbidden' };
    console.error({ action: 'admin.tenant.status', error });
    return { ok: false, code: 'failed' };
  }
}

export async function resetInstAdminPasswordAction(
  _previous: AdminRecoveryResult | null,
  form: FormData,
): Promise<AdminRecoveryResult> {
  const parsed = resetInstAdminPasswordSchema.safeParse({
    tenantId: form.get('tenantId'),
    targetUserId: form.get('targetUserId'),
    reason: form.get('reason'),
    password: form.get('password'),
  });
  if (!parsed.success) return { ok: false, code: 'invalid' };

  try {
    const meta = accessMeta(await headers());
    const res = await resetAdminTenantAdminPassword({ ...parsed.data, meta });
    if (!res.ok) {
      const map = {
        FORBIDDEN: 'forbidden',
        NOT_FOUND: 'notFound',
        INVALID_PASSWORD: 'invalidPassword',
        RATE_LIMITED: 'rateLimited',
      } as const;
      return { ok: false, code: map[res.code] };
    }
    return { ok: true, tempPassword: res.tempPassword };
  } catch (error) {
    if (error instanceof AuthzError) return { ok: false, code: 'forbidden' };
    console.error({ action: 'admin.inst_admin_password_reset' });
    return { ok: false, code: 'failed' };
  }
}

export async function updatePlatformSettingsAction(
  _previous: PlatformSettingsResult | null,
  form: FormData,
): Promise<PlatformSettingsResult> {
  const rawString = (key: string) => {
    const val = form.get(key);
    return typeof val === 'string' ? val : '';
  };
  const parsed = platformSettingsSchema.safeParse({
    apkDownloadUrl: rawString('apkDownloadUrl'),
    inviteMessageBn: rawString('inviteMessageBn'),
    inviteMessageEn: rawString('inviteMessageEn'),
  });
  if (!parsed.success) {
    return { ok: false, code: 'invalid', fieldErrors: parsed.error.flatten().fieldErrors };
  }
  try {
    const settings = await saveAdminPlatformSettings(parsed.data);
    revalidatePath('/[locale]/admin/settings', 'page');
    revalidatePath('/[locale]/t/[slug]/settings/users', 'page');
    return { ok: true, settings };
  } catch (error) {
    if (error instanceof AuthzError) return { ok: false, code: 'forbidden' };
    console.error({ action: 'admin.platform_settings.update', error });
    return { ok: false, code: 'failed' };
  }
}

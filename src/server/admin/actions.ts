'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { accessMeta } from '@/server/auth/impersonation-store';
import { AuthzError } from '@/server/auth/rbac';
import { resetInstAdminPasswordSchema, tenantStatusSchema } from './schemas';
import { resetAdminTenantAdminPassword, setAdminTenantStatus } from './tenants';

export type TenantStatusResult = { ok: true } | { ok: false; code: 'invalid' | 'forbidden' | 'stale' | 'failed' };

export type AdminRecoveryResult =
  | { ok: true; tempPassword: string }
  | { ok: false; code: 'invalid' | 'forbidden' | 'notFound' | 'invalidPassword' | 'rateLimited' | 'failed' };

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

'use server';

import { revalidatePath } from 'next/cache';
import { AuthzError } from '@/server/auth/rbac';
import { tenantStatusSchema } from './schemas';
import { setAdminTenantStatus } from './tenants';

export type TenantStatusResult = { ok: true } | { ok: false; code: 'invalid' | 'forbidden' | 'stale' | 'failed' };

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

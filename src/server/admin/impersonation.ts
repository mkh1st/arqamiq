'use server';

import { cookies, headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { revalidatePath } from 'next/cache';
import { redirect } from '@/i18n/navigation';
import { getAuth } from '@/server/auth/auth';
import { accessCookie, accessReason, beginAccess, elevateAccess, endAccess } from '@/server/auth/impersonation-store';
import { requireSuperAdmin } from './auth';

const value = (data: FormData, key: string) => String(data.get(key) ?? '');

export async function startAccessAction(_state: boolean, data: FormData): Promise<boolean> {
  const jar = await cookies();
  await requireSuperAdmin();
  const reason = accessReason.safeParse(value(data, 'reason'));
  const [tenantId, targetId] = value(data, 'member').split(':');
  if (!reason.success || !tenantId || !targetId) return false;
  const deps = getAuth();
  const access = await beginAccess(deps, await headers(), tenantId, targetId, reason.data);
  if (!access) return false;
  jar.set(accessCookie, access.id, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: 60 * 60 * 24 * 7,
    secure: String(deps.auth.options.baseURL).startsWith('https://'),
  });
  redirect({ href: `/t/${access.slug}`, locale: await getLocale() });
  return true;
}

export async function elevateAccessAction(_state: boolean, data: FormData): Promise<boolean> {
  const id = (await cookies()).get(accessCookie)?.value;
  const reason = accessReason.safeParse(value(data, 'reason'));
  const password = value(data, 'password');
  if (!id || !reason.success || password.length < 1 || password.length > 128) return false;
  if (!(await elevateAccess(getAuth(), await headers(), id, password, reason.data))) return false;
  revalidatePath('/', 'layout');
  return true;
}

export async function exitAccessAction(): Promise<void> {
  const jar = await cookies();
  const id = jar.get(accessCookie)?.value;
  if (id) await endAccess(getAuth(), await headers(), id, 'exit');
  jar.delete(accessCookie);
  redirect({ href: '/admin', locale: await getLocale() });
}

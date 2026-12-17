'use server';

import { revalidatePath } from 'next/cache';
import { cookies, headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { getAuth } from './auth';
import { landingFor } from '@/server/tenants/signup';
import { changePassword, signIn, signOut, signUp, unlinkGoogleAccount, updateOwnProfile, type UnlinkGoogleResult } from './service';
import { accessCookie, endAccess } from './impersonation-store';
import { currentUser } from './session';
import { respondToInvitation } from './staff';

/** What a form shows after a failed submit. The password is never sent back. */
export type FormState = {
  code?: 'INVALID_INPUT' | 'INVALID_CREDENTIALS' | 'ACCOUNT_EXISTS' | 'RATE_LIMITED' | 'SERVER_ERROR';
  fieldErrors?: Record<string, string[]>;
  retryAfterSec?: number;
  values?: { name?: string; identifier?: string };
} | null;

const text = (f: FormData, k: string) => (typeof f.get(k) === 'string' ? (f.get(k) as string) : '');

function deps() {
  try {
    return getAuth(); // throws when the environment is incomplete: answer with a generic error, never a stack trace
  } catch (e) {
    console.error({ action: 'auth.config', error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

export async function signUpAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const values = { name: text(formData, 'name'), identifier: text(formData, 'identifier') };
  const d = deps();
  if (!d) return { code: 'SERVER_ERROR', values };
  const r = await signUp({ ...d, headers: await headers() }, { ...values, password: text(formData, 'password') });
  if (!r.ok) return { code: r.code, values, ...('fieldErrors' in r ? { fieldErrors: r.fieldErrors } : {}), ...('retryAfterSec' in r ? { retryAfterSec: r.retryAfterSec } : {}) };
  (await cookies()).delete(accessCookie);
  redirect({ href: await landingFor(d.db, r.user.id), locale: await getLocale() }); // the session cookie was set by Better Auth's nextCookies plugin
  return null;
}

export async function signInAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const values = { identifier: text(formData, 'identifier') };
  const d = deps();
  if (!d) return { code: 'SERVER_ERROR', values };
  const jar = await cookies();
  const hdrs = await headers();
  const id = jar.get(accessCookie)?.value;
  if (id) await endAccess(d, hdrs, id, 'logout');
  const r = await signIn({ ...d, headers: hdrs }, { identifier: values.identifier, password: text(formData, 'password') });
  if (!r.ok) return { code: r.code, values, ...('retryAfterSec' in r ? { retryAfterSec: r.retryAfterSec } : {}) };
  jar.delete(accessCookie);
  const locale = await getLocale();
  if (r.user.mustChangePassword) {
    redirect({ href: '/change-password', locale });
    return null;
  }
  redirect({ href: await landingFor(d.db, r.user.id), locale });
  return null;
}

export async function signOutAction(): Promise<void> {
  const d = deps();
  if (d) {
    const jar = await cookies();
    const hdrs = await headers();
    const id = jar.get(accessCookie)?.value;
    try {
      if (id) await endAccess(d, hdrs, id, 'logout');
    } catch {
      console.error({ action: 'impersonation.logout', error: 'Audit closure failed' });
    } finally {
      jar.delete(accessCookie);
      await signOut({ ...d, headers: hdrs });
    }
  }
  redirect({ href: '/login', locale: await getLocale() });
}

export type ProfileState = 'invalid' | 'forbidden' | 'failed' | 'saved' | null;

export async function updateOwnProfileAction(_state: ProfileState, form: FormData): Promise<ProfileState> {
  const user = await currentUser();
  if (!user || user.mustChangePassword || (await cookies()).has(accessCookie)) return 'forbidden';
  try {
    const result = await updateOwnProfile({ ...getAuth(), headers: await headers() }, user.id, text(form, 'name'));
    if (result === 'saved') revalidatePath(`/${await getLocale()}`, 'layout');
    return result;
  } catch {
    return 'failed';
  }
}

export type ChangePasswordFormState = {
  code?: 'INVALID_INPUT' | 'INVALID_CREDENTIALS' | 'PASSWORD_MISMATCH' | 'SERVER_ERROR';
  fieldErrors?: Record<string, string[]>;
} | null;

export async function changePasswordAction(
  _prev: ChangePasswordFormState,
  formData: FormData,
): Promise<ChangePasswordFormState> {
  const user = await currentUser();
  const locale = await getLocale();
  if (!user) {
    redirect({ href: '/login', locale });
    return null;
  }
  if ((await cookies()).has(accessCookie)) return { code: 'INVALID_CREDENTIALS' };
  const currentPassword = text(formData, 'currentPassword');
  const newPassword = text(formData, 'newPassword');
  const confirmPassword = text(formData, 'confirmPassword');
  if (newPassword !== confirmPassword) {
    return { code: 'PASSWORD_MISMATCH', fieldErrors: { confirmPassword: ['mismatch'] } };
  }
  const d = deps();
  if (!d) return { code: 'SERVER_ERROR' };
  const r = await changePassword({ ...d, headers: await headers() }, user.id, { currentPassword, newPassword });
  if (!r.ok) return { code: r.code, ...('fieldErrors' in r ? { fieldErrors: r.fieldErrors } : {}) };
  revalidatePath(`/${locale}`, 'layout');
  redirect({ href: await landingFor(d.db, user.id), locale });
  return null;
}

export type OwnPasswordState =
  | { ok: true }
  | { ok: false; code: 'INVALID_INPUT' | 'INVALID_CREDENTIALS' | 'PASSWORD_MISMATCH' | 'FORBIDDEN' | 'SERVER_ERROR' }
  | null;

export async function changeOwnPasswordAction(
  _prev: OwnPasswordState,
  formData: FormData,
): Promise<OwnPasswordState> {
  const user = await currentUser();
  if (!user || user.mustChangePassword || (await cookies()).has(accessCookie)) {
    return { ok: false, code: 'FORBIDDEN' };
  }
  const currentPassword = text(formData, 'currentPassword');
  const newPassword = text(formData, 'newPassword');
  const confirmPassword = text(formData, 'confirmPassword');
  if (newPassword !== confirmPassword) {
    return { ok: false, code: 'PASSWORD_MISMATCH' };
  }
  const d = deps();
  if (!d) return { ok: false, code: 'SERVER_ERROR' };
  const r = await changePassword({ ...d, headers: await headers() }, user.id, { currentPassword, newPassword });
  if (!r.ok) return { ok: false, code: r.code };
  return { ok: true };
}

export async function respondInvitationAction(
  membershipId: string,
  decision: 'accept' | 'decline',
): Promise<{ ok: true; slug: string; decision: 'accept' | 'decline' } | { ok: false; code: 'UNAUTHORIZED' | 'NOT_FOUND' | 'TENANT_SUSPENDED' | 'SERVER_ERROR' }> {
  if ((await cookies()).has(accessCookie)) return { ok: false, code: 'UNAUTHORIZED' };
  const user = await currentUser();
  if (!user) return { ok: false, code: 'UNAUTHORIZED' };
  const d = deps();
  if (!d) return { ok: false, code: 'SERVER_ERROR' };
  const hdrs = await headers();
  const fwd = hdrs.get('x-forwarded-for');
  const ipAddress = fwd ? fwd.split(',')[0]?.trim() || null : hdrs.get('x-real-ip');
  const res = await respondToInvitation(
    { db: d.db, client: d.client },
    user.id,
    membershipId,
    decision,
    { ipAddress, userAgent: hdrs.get('user-agent') },
  );
  if (res.ok) {
    const locale = await getLocale();
    revalidatePath(`/${locale}`, 'layout');
  }
  return res;
}

export type UnlinkGoogleState = UnlinkGoogleResult | null;

export async function unlinkGoogleAction(): Promise<UnlinkGoogleState> {
  const user = await currentUser();
  if (!user || user.mustChangePassword || (await cookies()).has(accessCookie)) return 'forbidden';
  const d = deps();
  if (!d) return 'failed';
  const res = await unlinkGoogleAccount({ ...d, headers: await headers() }, user.id);
  if (res === 'unlinked') revalidatePath(`/${await getLocale()}/me`);
  return res;
}

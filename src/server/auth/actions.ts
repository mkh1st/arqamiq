'use server';

import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { getAuth } from './auth';
import { landingFor } from '@/server/tenants/signup';
import { signIn, signOut, signUp } from './service';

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
  redirect({ href: await landingFor(d.db, r.user.id), locale: await getLocale() }); // the session cookie was set by Better Auth's nextCookies plugin
  return null;
}

export async function signInAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const values = { identifier: text(formData, 'identifier') };
  const d = deps();
  if (!d) return { code: 'SERVER_ERROR', values };
  const r = await signIn({ ...d, headers: await headers() }, { identifier: values.identifier, password: text(formData, 'password') });
  if (!r.ok) return { code: r.code, values, ...('retryAfterSec' in r ? { retryAfterSec: r.retryAfterSec } : {}) };
  redirect({ href: await landingFor(d.db, r.user.id), locale: await getLocale() });
  return null;
}

export async function signOutAction(): Promise<void> {
  const d = deps();
  if (d) await signOut({ ...d, headers: await headers() });
  redirect({ href: '/login', locale: await getLocale() });
}

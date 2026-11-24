'use server';

import { revalidatePath } from 'next/cache';
import { getLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { getAuth } from '@/server/auth/auth';
import { currentUser } from '@/server/auth/session';
import { createInstitution } from './signup';

export type InstitutionFormState = {
  code?: 'INVALID_INPUT' | 'RATE_LIMITED' | 'SERVER_ERROR';
  fieldErrors?: Record<string, string[]>;
  retryAfterSec?: number;
  values?: Record<string, string>;
} | null;

const FIELDS = ['name', 'nameBn', 'mobile', 'email', 'address', 'idempotencyKey'] as const;

export async function createInstitutionAction(_prev: InstitutionFormState, formData: FormData): Promise<InstitutionFormState> {
  const locale = await getLocale();
  const user = await currentUser();
  if (!user) redirect({ href: '/login', locale });

  const values: Record<string, string> = {};
  for (const f of FIELDS) values[f] = typeof formData.get(f) === 'string' ? (formData.get(f) as string) : '';

  let d;
  try {
    d = getAuth();
  } catch (e) {
    console.error({ action: 'tenant.config', error: e instanceof Error ? e.message : String(e) });
    return { code: 'SERVER_ERROR', values };
  }
  const r = await createInstitution({ db: d.db, client: d.client, secret: d.auth.options.secret as string }, user!, values, locale === 'en' ? 'en' : 'bn');
  if (!r.ok) {
    return { code: r.code, values, ...('fieldErrors' in r ? { fieldErrors: r.fieldErrors } : {}), ...('retryAfterSec' in r ? { retryAfterSec: r.retryAfterSec } : {}) };
  }
  revalidatePath('/', 'layout'); // the app bar (institution list) is part of the layout: it must see the new membership
  redirect({ href: `/t/${r.slug}`, locale });
  return null;
}

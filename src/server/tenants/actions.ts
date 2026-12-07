'use server';

import { revalidatePath } from 'next/cache';
import { getLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { AuthzError } from '@/server/auth/rbac';
import { TenantError } from '@/db/repo';
import { updateInstitutionProfile, uploadInstitutionLogo } from './profile';
import { currentAccess } from '@/server/auth/request-scope';
import { currentUser } from '@/server/auth/session';
import { createInstitution } from './signup';

export type InstitutionFormState = {
  code?: 'INVALID_INPUT' | 'RATE_LIMITED' | 'SERVER_ERROR' | 'FORBIDDEN' | 'TENANT_SUSPENDED' | 'READ_ONLY' | 'PROFILE_CHANGED';
  fieldErrors?: Record<string, string[]>;
  retryAfterSec?: number;
  values?: Record<string, string>;
} | null;

const FIELDS = ['type', 'name', 'nameBn', 'mobile', 'email', 'address', 'slug', 'idempotencyKey'] as const;

function readFields(formData: FormData, fields: readonly string[]) {
  return Object.fromEntries(fields.map((field) => {
    const value = formData.get(field);
    return [field, typeof value === 'string' ? value : ''];
  }));
}

export async function createInstitutionAction(_prev: InstitutionFormState, formData: FormData): Promise<InstitutionFormState> {
  const locale = await getLocale();
  if (await currentAccess()) return { code: 'FORBIDDEN' };
  const user = await currentUser();
  if (!user) redirect({ href: '/login', locale });

  const values = readFields(formData, FIELDS);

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

export async function updateInstitutionAction(slug: string, _prev: InstitutionFormState, formData: FormData): Promise<InstitutionFormState> {
  const ctx = await getCtx(slug);
  const values = readFields(formData, ['name', 'nameBn', 'mobile', 'address', 'slug', 'logoAttachmentId', 'version']);
  let result;
  try {
    result = await updateInstitutionProfile(ctx, getAuth(), values);
  } catch (error) {
    if (error instanceof AuthzError) return { code: error.code, values };
    if (error instanceof TenantError && error.code === 'FORBIDDEN_FIELD') return { code: 'FORBIDDEN', values };
    console.error({ action: 'tenant.profile.update', tenantId: ctx.tenant.id, userId: ctx.user.id });
    return { code: 'SERVER_ERROR', values };
  }
  if (!result.ok) return { ...result, values };
  revalidatePath('/', 'layout');
  redirect({ href: `/t/${result.slug}/settings/profile?saved=1`, locale: await getLocale() });
  return null;
}

export async function uploadInstitutionLogoAction(slug: string, data: FormData): Promise<boolean> {
  const ctx = await getCtx(slug);
  try {
    const ok = await uploadInstitutionLogo(ctx, getAuth(), data.get('logo'));
    if (ok) revalidatePath('/', 'layout');
    return ok;
  } catch {
    return false;
  }
}

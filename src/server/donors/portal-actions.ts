'use server';

import { revalidatePath } from 'next/cache';
import { cookies, headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { getAuth, readAuthEnv } from '@/server/auth/auth';
import { submitDonorPaymentReport } from '@/db/repo';
import { toPoisha } from '@/lib/money';
import type { ActionResult } from '@/server/ledger/errors';
import { createDonorBkashCheckout } from '@/server/payments/donor-bkash';
import { donorPaymentReportSchema } from '@/server/payments/donor-reports';
import { getCurrentDonorSession } from './portal-session';
import {
  DONOR_SESSION_COOKIE,
  donorSignIn,
  donorSignOut,
} from './portal';

export type DonorLoginFormState = {
  code?: 'INVALID_INPUT' | 'INVALID_CREDENTIALS' | 'LOCKED' | 'RATE_LIMITED' | 'SERVER_ERROR';
  fieldErrors?: Record<string, string[]>;
  retryAfterSec?: number;
  values?: { slug?: string; donorCode?: string };
} | null;

const formText = (f: FormData, k: string) =>
  typeof f.get(k) === 'string' ? (f.get(k) as string) : '';

function isHttpsRequest(hdrs: Headers): boolean {
  const proto = hdrs.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (proto === 'https') return true;
  if (proto === 'http') return false;
  return process.env.BETTER_AUTH_URL?.startsWith('https://') ?? false;
}

function resolvePortalDeps() {
  try {
    const { db, client } = getAuth();
    const { secret } = readAuthEnv(process.env);
    return { db, client, secret };
  } catch (e) {
    console.error({
      action: 'donor.portal.config',
      error: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
}

export async function donorSignInAction(
  _prev: DonorLoginFormState,
  formData: FormData,
): Promise<DonorLoginFormState> {
  const values = {
    slug: formText(formData, 'slug'),
    donorCode: formText(formData, 'donorCode'),
  };
  const pin = formText(formData, 'pin');

  const deps = resolvePortalDeps();
  if (!deps) return { code: 'SERVER_ERROR', values };

  const hdrs = await headers();
  const cookieStore = await cookies();
  const replaceToken = cookieStore.get(DONOR_SESSION_COOKIE)?.value ?? null;

  const result = await donorSignIn(
    { ...deps, headers: hdrs, replaceToken },
    { slug: values.slug, donorCode: values.donorCode, pin },
  );

  if (!result.ok) {
    return {
      code: result.code,
      values,
      ...('fieldErrors' in result ? { fieldErrors: result.fieldErrors } : {}),
      ...('retryAfterSec' in result ? { retryAfterSec: result.retryAfterSec } : {}),
    };
  }

  cookieStore.set(DONOR_SESSION_COOKIE, result.token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(hdrs),
    path: '/',
    expires: result.expiresAt,
  });

  const locale = await getLocale();
  revalidatePath(`/${locale}/d`, 'layout');
  redirect({ href: '/d', locale });
  return null;
}

export async function donorSignOutAction(): Promise<void> {
  const hdrs = await headers();
  const cookieStore = await cookies();
  const token = cookieStore.get(DONOR_SESSION_COOKIE)?.value ?? null;
  const deps = resolvePortalDeps();
  if (deps && token) {
    try {
      await donorSignOut({ client: deps.client }, token);
    } catch (e) {
      console.error({
        action: 'donor.portal.signOut',
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  cookieStore.set(DONOR_SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(hdrs),
    path: '/',
    maxAge: 0,
  });

  const locale = await getLocale();
  revalidatePath(`/${locale}/d`, 'layout');
  redirect({ href: '/d/login', locale });
}

export async function reportDonorTransferAction(formData: FormData): Promise<boolean> {
  const session = await getCurrentDonorSession();
  if (!session) return false;
  try {
    const parsed = donorPaymentReportSchema.safeParse({
      paymentMethodId: formText(formData, 'paymentMethodId'),
      reference: formText(formData, 'reference'),
      amount: toPoisha(formText(formData, 'amount')),
      note: formText(formData, 'note'),
    });
    if (!parsed.success) return false;
    const id = await submitDonorPaymentReport(getAuth().client, {
      ...parsed.data, sessionId: session.sessionId, tenantId: session.tenant.id, donorId: session.donor.id, now: new Date(),
    });
    if (!id) return false;
    revalidatePath('/[locale]/d', 'page');
    return true;
  } catch {
    return false;
  }
}

function resolveRequestOrigin(hdrs: Headers): string {
  const envUrl = process.env.BETTER_AUTH_URL;
  if (envUrl) {
    try {
      return new URL(envUrl).origin;
    } catch {
      // fall through to request headers
    }
  }
  const proto = hdrs.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https';
  const host = hdrs.get('x-forwarded-host')?.split(',')[0]?.trim() || hdrs.get('host') || 'localhost';
  return `${proto}://${host}`;
}

export async function startDonorBkashCheckoutAction(rawInput: {
  paymentMethodId: string;
  fundId: string;
  headId: string;
  subtypeId?: string | null;
  pledgeId?: string | null;
  amount: string;
}): Promise<ActionResult<{ intentId: string; bkashURL: string }>> {
  const session = await getCurrentDonorSession();
  if (!session) {
    return { ok: false, code: 'FORBIDDEN' };
  }

  let amountPoisha: number;
  try {
    amountPoisha = toPoisha(typeof rawInput?.amount === 'string' ? rawInput.amount : '');
  } catch {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: { amount: ['invalid'] } };
  }

  let db;
  let client;
  try {
    ({ db, client } = getAuth());
  } catch {
    return { ok: false, code: 'SERVER_ERROR' };
  }

  const [hdrs, rawLocale] = await Promise.all([headers(), getLocale()]);
  const locale = rawLocale === 'en' ? 'en' : 'bn';
  const origin = resolveRequestOrigin(hdrs);
  const ipAddress = hdrs.get('x-forwarded-for')?.split(',')[0]?.trim() ?? hdrs.get('x-real-ip');

  const res = await createDonorBkashCheckout(
    { db, client },
    {
      sessionId: session.sessionId,
      tenant: { id: session.tenant.id },
      donor: { id: session.donor.id },
    },
    {
      paymentMethodId: rawInput?.paymentMethodId,
      fundId: rawInput?.fundId,
      headId: rawInput?.headId,
      subtypeId: rawInput?.subtypeId ?? null,
      pledgeId: rawInput?.pledgeId ?? null,
      amount: amountPoisha,
      locale,
    },
    {
      origin,
      ipAddress,
      userAgent: hdrs.get('user-agent'),
    },
  );

  if (!res.ok) return res;

  revalidatePath(`/${locale}/d`, 'page');
  return {
    ok: true,
    data: {
      intentId: res.data.intentId,
      bkashURL: res.data.bkashURL,
    },
  };
}

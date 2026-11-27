'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireRole } from '@/server/auth/rbac';
import type { ActionResult } from '@/server/ledger/errors';
import {
  createFund,
  createHead,
  createPaymentMethod,
  createSubtype,
  mapSettingsError,
  toggleFundActive,
  toggleHeadActive,
  togglePaymentMethodActive,
  toggleSubtypeActive,
  updateFund,
  updateHead,
  updatePaymentMethod,
  updateSubtype,
  type AuditRequestMeta,
  type FundSettingsDto,
  type HeadSettingsDto,
  type PaymentMethodSettingsDto,
  type SettingsErrorCode,
  type SubtypeSettingsDto,
} from './service';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

async function runSettingsMutation<T>(
  slug: string,
  actionName: string,
  fn: (ctx: Awaited<ReturnType<typeof getCtx>>, meta: AuditRequestMeta) => Promise<ActionResult<T, SettingsErrorCode>>,
): Promise<ActionResult<T, SettingsErrorCode>> {
  const ctx = await getCtx(slug);
  let result: ActionResult<T, SettingsErrorCode>;
  try {
    requireRole(ctx, 'inst_admin');
    assertWritable(ctx);
    const hdrs = await headers();
    result = await fn(ctx, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapSettingsError(err);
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

export async function createFundAction(slug: string, input: unknown): Promise<ActionResult<FundSettingsDto, SettingsErrorCode>> {
  return runSettingsMutation(slug, 'settings.fund.create', (ctx, meta) => {
    const { db, client } = getAuth();
    return createFund(ctx, { db, client }, input, meta);
  });
}

export async function updateFundAction(slug: string, input: unknown): Promise<ActionResult<FundSettingsDto, SettingsErrorCode>> {
  return runSettingsMutation(slug, 'settings.fund.update', (ctx, meta) => {
    const { db, client } = getAuth();
    return updateFund(ctx, { db, client }, input, meta);
  });
}

export async function toggleFundActiveAction(slug: string, input: unknown): Promise<ActionResult<FundSettingsDto, SettingsErrorCode>> {
  return runSettingsMutation(slug, 'settings.fund.toggleActive', (ctx, meta) => {
    const { db, client } = getAuth();
    return toggleFundActive(ctx, { db, client }, input, meta);
  });
}

export async function createHeadAction(slug: string, input: unknown): Promise<ActionResult<HeadSettingsDto, SettingsErrorCode>> {
  return runSettingsMutation(slug, 'settings.head.create', (ctx, meta) => {
    const { db, client } = getAuth();
    return createHead(ctx, { db, client }, input, meta);
  });
}

export async function updateHeadAction(slug: string, input: unknown): Promise<ActionResult<HeadSettingsDto, SettingsErrorCode>> {
  return runSettingsMutation(slug, 'settings.head.update', (ctx, meta) => {
    const { db, client } = getAuth();
    return updateHead(ctx, { db, client }, input, meta);
  });
}

export async function toggleHeadActiveAction(slug: string, input: unknown): Promise<ActionResult<HeadSettingsDto, SettingsErrorCode>> {
  return runSettingsMutation(slug, 'settings.head.toggleActive', (ctx, meta) => {
    const { db, client } = getAuth();
    return toggleHeadActive(ctx, { db, client }, input, meta);
  });
}

export async function createSubtypeAction(slug: string, input: unknown): Promise<ActionResult<SubtypeSettingsDto, SettingsErrorCode>> {
  return runSettingsMutation(slug, 'settings.subtype.create', (ctx, meta) => {
    const { db, client } = getAuth();
    return createSubtype(ctx, { db, client }, input, meta);
  });
}

export async function updateSubtypeAction(slug: string, input: unknown): Promise<ActionResult<SubtypeSettingsDto, SettingsErrorCode>> {
  return runSettingsMutation(slug, 'settings.subtype.update', (ctx, meta) => {
    const { db, client } = getAuth();
    return updateSubtype(ctx, { db, client }, input, meta);
  });
}

export async function toggleSubtypeActiveAction(slug: string, input: unknown): Promise<ActionResult<SubtypeSettingsDto, SettingsErrorCode>> {
  return runSettingsMutation(slug, 'settings.subtype.toggleActive', (ctx, meta) => {
    const { db, client } = getAuth();
    return toggleSubtypeActive(ctx, { db, client }, input, meta);
  });
}

export async function createPaymentMethodAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<PaymentMethodSettingsDto, SettingsErrorCode>> {
  return runSettingsMutation(slug, 'settings.paymentMethod.create', (ctx, meta) => {
    const { db, client } = getAuth();
    return createPaymentMethod(ctx, { db, client }, input, meta);
  });
}

export async function updatePaymentMethodAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<PaymentMethodSettingsDto, SettingsErrorCode>> {
  return runSettingsMutation(slug, 'settings.paymentMethod.update', (ctx, meta) => {
    const { db, client } = getAuth();
    return updatePaymentMethod(ctx, { db, client }, input, meta);
  });
}

export async function togglePaymentMethodActiveAction(
  slug: string,
  input: unknown,
): Promise<ActionResult<PaymentMethodSettingsDto, SettingsErrorCode>> {
  return runSettingsMutation(slug, 'settings.paymentMethod.toggleActive', (ctx, meta) => {
    const { db, client } = getAuth();
    return togglePaymentMethodActive(ctx, { db, client }, input, meta);
  });
}

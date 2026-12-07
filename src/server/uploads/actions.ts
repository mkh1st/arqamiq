'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireRole } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult } from '@/server/ledger/errors';
import { getSignedAttachmentUrl, saveAttachment, type AttachmentRow, type SignedGetData } from './service';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

export async function saveAttachmentAction(slug: string, input: unknown): Promise<ActionResult<AttachmentRow>> {
  const ctx = await getCtx(slug);

  let result: ActionResult<AttachmentRow>;
  try {
    requireRole(ctx, 'collector');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    result = await saveAttachment(ctx, { db, client }, input, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'attachment.save.action',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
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

export async function getAttachmentUrlAction(slug: string, input: unknown): Promise<ActionResult<SignedGetData>> {
  const ctx = await getCtx(slug);

  try {
    requireRole(ctx, 'collector');
    const { db, client } = getAuth();
    return await getSignedAttachmentUrl(ctx, { db, client }, process.env, input);
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'attachment.get.action',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

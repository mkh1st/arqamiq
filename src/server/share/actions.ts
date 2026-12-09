'use server';

import { headers } from 'next/headers';
import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { assertWritable, requireHasCapability } from '@/server/auth/rbac';
import { mapLedgerError, type ActionResult } from '@/server/ledger/errors';
import { recordShareAudit, type RecordShareResultData } from './audit';
import { listShareRecipients, type ShareRecipientDto } from './recipients';

function clientIp(hdrs: Headers): string | null {
  const fwd = hdrs.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return hdrs.get('x-real-ip');
}

/** Loads active tenant recipients (donors) eligible for WhatsApp sharing inside caller's tenant. */
export async function listShareRecipientsAction(slug: string): Promise<ActionResult<ShareRecipientDto[]>> {
  const ctx = await getCtx(slug);
  try {
    requireHasCapability(ctx, 'receipt.share');
    const { db, client } = getAuth();
    const items = await listShareRecipients(ctx, { db, client });
    return { ok: true, data: items };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'share.recipients.list',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/** Records a share audit log (who, receipt/count, channel) without message bodies. */
export async function recordShareAuditAction(slug: string, input: unknown): Promise<ActionResult<RecordShareResultData>> {
  const ctx = await getCtx(slug);
  try {
    requireHasCapability(ctx, 'receipt.share');
    assertWritable(ctx);
    const { db, client } = getAuth();
    const hdrs = await headers();
    return await recordShareAudit(ctx, { db, client }, input, {
      ipAddress: clientIp(hdrs),
      userAgent: hdrs.get('user-agent'),
    });
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'share.whatsapp.audit',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

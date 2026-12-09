import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { audit } from '@/server/audit';
import { assertWritable, requireCan, requireHasCapability } from '@/server/auth/rbac';
import { LedgerError, type ActionResult } from '@/server/ledger/errors';
import { recordShareAuditSchema } from './schemas';

export interface ShareAuditMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface RecordShareResultData {
  audited: true;
  channel: string;
  recipientCount: number;
  receiptId: string | null;
}

/**
 * Records a WhatsApp share action in `audit_logs` within `tenantDb(ctx).write`.
 * Logs ONLY who shared, channel, receipt reference (if any), and recipient count — NEVER the message content,
 * shareToken, phone numbers, or any secrets.
 */
export async function recordShareAudit(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: ShareAuditMeta = {},
): Promise<ActionResult<RecordShareResultData>> {
  requireHasCapability(ctx, 'receipt.share');
  assertWritable(ctx);

  const parsed = recordShareAuditSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }

  const input = parsed.data;
  const tdb = createTenantDb(ctx, deps);

  let receiptNo: string | null = null;
  if (input.receiptId) {
    const receipt = await tdb.get(tables.receipts, input.receiptId);
    if (!receipt) throw new LedgerError('NOT_FOUND');
    const entry = await tdb.get(tables.journalEntries, receipt.entryId);
    if (!entry) throw new LedgerError('NOT_FOUND');
    // Collectors can only share receipts for their own posted entries (CONTEXT §5)
    requireCan(ctx, 'receipt.share', { createdBy: entry.createdBy });
    receiptNo = receipt.receiptNo;
  }

  await tdb.write(async (w) => {
    await audit(w, ctx, {
      action: 'share.whatsapp',
      entityType: input.receiptId ? 'receipt' : 'share_batch',
      entityId: input.receiptId ?? undefined,
      after: {
        channel: input.channel,
        recipientCount: input.recipientCount,
        receiptNo,
        templateKey: input.templateKey ?? 'custom',
        hasFile: Boolean(input.hasFile),
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
  });

  return {
    ok: true,
    data: {
      audited: true,
      channel: input.channel,
      recipientCount: input.recipientCount,
      receiptId: input.receiptId ?? null,
    },
  };
}

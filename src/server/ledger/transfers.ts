import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { audit } from '@/server/audit';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from './errors';
import { trimText } from './schemas';

export interface CancelTransferResultData {
  transferId: string;
  status: 'cancelled';
}

/**
 * Cancels a `pending_approval` interfund transfer (allowed for any active `inst_admin` of the tenant).
 * Serves as the escape hatch when `LEDGER:ADMIN_CHANGE_BLOCKED` prevents demoting/disabling an admin
 * while a restricted-fund transfer is pending (LEDGER_RULES I13 / P5-S02).
 */
export async function cancelPendingTransfer(
  ctx: Ctx,
  deps: TenantDbDeps,
  transferId: string,
  note?: string | null,
  meta: { ipAddress?: string | null; userAgent?: string | null } = {},
): Promise<ActionResult<CancelTransferResultData>> {
  try {
    requireCan(ctx, 'transfer.manage');
    assertWritable(ctx);
    const id = trimText(transferId);
    if (!id) throw new LedgerError('INVALID_INPUT');

    const cleanNote = note ? trimText(note).slice(0, 300) || null : null;
    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    const cancelled = await tdb.write(async (w) => {
      const existing = await w.require(tables.interfundTransfers, id);
      if (existing.status !== 'pending_approval') {
        throw new LedgerError('TRANSFER_STATE');
      }
      const updated = await w.update(tables.interfundTransfers, existing.id, {
        status: 'cancelled',
        decidedAt: new Date(),
        decisionNote: cleanNote,
      });
      if (!updated) throw new LedgerError('NOT_FOUND');

      await audit(w, ctx, {
        action: 'transfer.cancel',
        entityType: 'interfund_transfer',
        entityId: updated.id,
        before: { status: existing.status, fromFundId: existing.fromFundId, amount: existing.amount },
        after: { status: updated.status, decisionNote: updated.decisionNote },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      return updated;
    });

    return { ok: true, data: { transferId: cancelled.id, status: 'cancelled' } };
  } catch (err) {
    return mapLedgerError(err);
  }
}

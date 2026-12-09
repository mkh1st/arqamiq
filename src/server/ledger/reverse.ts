import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx } from '@/db/repo';
import { fiscalYear, todayDhaka } from '@/lib/date';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, requireCan, requireHasCapability } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from './errors';
import type { JournalEntryRow, LedgerDeps, PostEntryOpts, ReceiptRow } from './post';
import { reverseEntrySchema } from './schemas';

export interface ReverseEntryResultData {
  entry: JournalEntryRow;
  voidedReceipt: ReceiptRow | null;
  replay: boolean;
}

/**
 * Posts a mirrored reversal entry for an existing posted entry and voids its receipt if one exists
 * (LEDGER_RULES §5.6, invariant I10). Runs inside one `withWrite()` transaction via `ledgerWriter: true`.
 */
export async function reverseEntry(
  ctx: Ctx,
  deps: LedgerDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<ReverseEntryResultData>> {
  const parsed = reverseEntrySchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    assertWritable(ctx);
    // Coarse capability check before acquiring the write lock; same-Dhaka-day & ownership checks run inside tx.
    requireHasCapability(ctx, 'entry.reverse');

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    const result = await tdb.write(async (w): Promise<ReverseEntryResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const target = await w.require(tables.journalEntries, input.entryId);

      // Authorise before idempotency lookup so unauthorised callers cannot probe idempotency keys
      requireCan(ctx, 'entry.reverse', { createdBy: target.createdBy, postedAt: target.postedAt ?? undefined }, now);

      // Idempotency lookup (private to creator & scoped to tenant)
      const [existing] = await w.select(tables.journalEntries, eq(tables.journalEntries.idempotencyKey, input.idempotencyKey));
      if (existing) {
        if (
          existing.createdBy !== ctx.user.id ||
          existing.actorUserId !== ctx.actor.id ||
          existing.status !== 'posted' ||
          existing.type !== 'reversal' ||
          existing.reversesEntryId !== target.id ||
          existing.reversalReason !== input.reason
        ) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        const [voidedReceipt] = await w.select(tables.receipts, eq(tables.receipts.entryId, target.id));
        return { entry: existing, voidedReceipt: voidedReceipt ?? null, replay: true };
      }

      if (target.status !== 'posted' || target.type === 'reversal' || target.type === 'transfer') {
        throw new LedgerError('BAD_REVERSAL');
      }

      const [alreadyReversed] = await w.select(tables.journalEntries, eq(tables.journalEntries.reversesEntryId, target.id));
      if (alreadyReversed) {
        throw new LedgerError('ALREADY_REVERSED');
      }

      if (target.type === 'loan_receive' || target.type === 'loan_give') {
        const [loan] = await w.select(tables.loans, eq(tables.loans.openEntryId, target.id));
        if (loan && loan.repaidAmount > 0) {
          throw new LedgerError('BAD_REVERSAL');
        }
      }

      const origLines = (await w.select(tables.journalLines, eq(tables.journalLines.entryId, target.id))).sort(
        (a, b) => a.lineNo - b.lineNo,
      );
      if (origLines.length < 2) {
        throw new LedgerError('BAD_REVERSAL');
      }

      const entryDate = todayDhaka(now);
      const fy = fiscalYear(entryDate);
      const [locked] = await w.select(tables.periodLocks, eq(tables.periodLocks.period, entryDate.slice(0, 7)));
      if (locked) throw new LedgerError('PERIOD_LOCKED');

      const reversalId = ulid();
      await w.insert(tables.journalEntries, {
        id: reversalId,
        type: 'reversal',
        status: 'draft',
        entryDate,
        fiscalYear: fy,
        fundId: target.fundId,
        headId: target.headId,
        subtypeId: target.subtypeId,
        donorId: target.donorId,
        paymentMethodId: target.paymentMethodId,
        amount: target.amount,
        isInKind: target.isInKind,
        memo: null,
        payerName: target.payerName,
        reversesEntryId: target.id,
        reversalReason: input.reason,
        idempotencyKey: input.idempotencyKey,
        createdBy: ctx.user.id,
        actorUserId: ctx.actor.id,
        impersonationSessionId: ctx.impersonation?.id ?? null,
        postedAt: null,
        createdAt: now,
      });

      for (const [idx, line] of origLines.entries()) {
        await w.insert(tables.journalLines, {
          id: ulid(),
          entryId: reversalId,
          lineNo: idx + 1,
          accountId: line.accountId,
          fundId: line.fundId,
          headId: line.headId,
          debit: line.credit,
          credit: line.debit,
          memo: line.memo,
        });
      }

      // Posting fires triggers I1, I5, I6 (NEGATIVE_BALANCE if spent), I9, I10
      const posted = await w.update(tables.journalEntries, reversalId, { status: 'posted', postedAt: now });
      if (!posted) throw new Error('posted reversal missing after update');

      const [origReceipt] = await w.select(tables.receipts, eq(tables.receipts.entryId, target.id));
      let voidedReceipt: ReceiptRow | null = null;
      if (origReceipt) {
        voidedReceipt = await w.update(tables.receipts, origReceipt.id, { voidedByEntryId: posted.id });
      }

      // Mirror positive pledge allocations as negative un-allocations so `pa_after_insert`
      // decrements `pledge_periods.paid_amount` and restores `paid` -> `partial` -> `unpaid` (LEDGER_RULES §5.5).
      const origAllocations = await w.select(tables.pledgeAllocations, eq(tables.pledgeAllocations.entryId, target.id));
      let reversedAllocationsCount = 0;
      for (const alloc of origAllocations) {
        if (alloc.amount > 0) {
          await w.insert(tables.pledgeAllocations, {
            id: ulid(),
            pledgePeriodId: alloc.pledgePeriodId,
            entryId: posted.id,
            amount: -alloc.amount,
            createdAt: now,
          });
          reversedAllocationsCount++;
        }
      }

      // Mirror positive loan payments as negative un-payments, decrement `loans.repaid_amount`,
      // and restore `loans.status = 'open'` when reversing `loan_repay` or `loan_collect`.
      let reversedLoanPaymentsCount = 0;
      if (target.type === 'loan_repay' || target.type === 'loan_collect') {
        const origLoanPayments = await w.select(tables.loanPayments, eq(tables.loanPayments.entryId, target.id));
        for (const lp of origLoanPayments) {
          if (lp.amount > 0) {
            const loan = await w.require(tables.loans, lp.loanId);
            const nextRepaid = loan.repaidAmount - lp.amount;
            if (nextRepaid < 0) {
              throw new LedgerError('BAD_REVERSAL');
            }
            await w.insert(tables.loanPayments, {
              id: ulid(),
              loanId: lp.loanId,
              entryId: posted.id,
              amount: -lp.amount,
              createdAt: now,
            });
            await w.update(tables.loans, loan.id, {
              repaidAmount: nextRepaid,
              status: 'open',
              updatedAt: now,
            });
            reversedLoanPaymentsCount++;
          }
        }
      }

      await audit(w, ctx, {
        action: 'entry.reverse',
        entityType: 'journal_entry',
        entityId: posted.id,
        before: {
          targetEntryId: target.id,
          targetType: target.type,
          targetAmount: target.amount,
          receiptNo: origReceipt?.receiptNo ?? null,
          voidedByEntryId: origReceipt?.voidedByEntryId ?? null,
        },
        after: {
          reversalEntryId: posted.id,
          reversesEntryId: target.id,
          reason: input.reason,
          entryDate: posted.entryDate,
          amount: posted.amount,
          receiptNo: voidedReceipt?.receiptNo ?? null,
          voidedByEntryId: voidedReceipt?.voidedByEntryId ?? null,
          idempotencyKey: posted.idempotencyKey,
          ...(reversedAllocationsCount > 0 ? { reversedAllocationsCount } : {}),
          ...(reversedLoanPaymentsCount > 0 ? { reversedLoanPaymentsCount } : {}),
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return { entry: posted, voidedReceipt, replay: false };
    });

    return { ok: true, data: result };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'entry.reverse',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

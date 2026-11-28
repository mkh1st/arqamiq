import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { fiscalYear, isEntryDate, todayDhaka } from '@/lib/date';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from './errors';
import { poishaAmountSchema, trimText } from './schemas';

const openingBalanceSchema = z.object({
  fundId: z.string().transform(trimText).refine((v) => v.length >= 1 && v.length <= 64, 'required'),
  amount: poishaAmountSchema,
  entryDate: z.string().transform(trimText).refine(isEntryDate, 'invalidDate'),
  memo: z
    .string()
    .transform((v) => {
      const t = trimText(v);
      return t.length === 0 ? null : t;
    })
    .refine((v) => v === null || v.length <= 300, 'tooLong')
    .nullish()
    .transform((v) => v ?? null),
  idempotencyKey: z
    .string()
    .transform(trimText)
    .refine((v) => /^[A-Za-z0-9:_-]{8,64}$/.test(v), 'invalid'),
});

export interface OpeningBalanceResultData {
  entryId: string;
  fundId: string;
  amount: number;
  entryDate: string;
  replay: boolean;
}

export interface OpeningBalanceOpts {
  now?: Date;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/**
 * Posts a one-time `opening_balance` journal entry for a fund (Dr asset_cash / Cr equity_opening).
 * Allowed only by `inst_admin` (`period.manage`) when the fund has zero existing entries (LEDGER_RULES §5.7).
 */
export async function postOpeningBalance(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  opts: OpeningBalanceOpts = {},
): Promise<ActionResult<OpeningBalanceResultData>> {
  const parsed = openingBalanceSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    requireCan(ctx, 'period.manage', {}, now);
    assertWritable(ctx);

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    const data = await tdb.write(async (w): Promise<OpeningBalanceResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      // Idempotency check
      const [existing] = await w.select(tables.journalEntries, eq(tables.journalEntries.idempotencyKey, input.idempotencyKey));
      if (existing) {
        if (
          existing.type !== 'opening_balance' ||
          existing.status !== 'posted' ||
          existing.createdBy !== ctx.user.id ||
          existing.actorUserId !== ctx.actor.id ||
          existing.fundId !== input.fundId ||
          existing.amount !== input.amount ||
          existing.entryDate !== input.entryDate ||
          existing.memo !== input.memo
        ) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        return {
          entryId: existing.id,
          fundId: input.fundId,
          amount: existing.amount,
          entryDate: existing.entryDate,
          replay: true,
        };
      }

      const today = todayDhaka(now);
      if (input.entryDate > today) throw new LedgerError('FUTURE_DATE');

      const [locked] = await w.select(tables.periodLocks, eq(tables.periodLocks.period, input.entryDate.slice(0, 7)));
      if (locked) throw new LedgerError('PERIOD_LOCKED');

      const fund = await w.require(tables.funds, input.fundId);
      if (!fund.isActive) throw new LedgerError('FUND_INACTIVE');

      // Fund must have zero existing entries (neither lines nor 0-line memo entries)
      const [existingLines, existingHeaders] = await Promise.all([
        w.select(tables.journalLines, eq(tables.journalLines.fundId, fund.id)),
        w.select(tables.journalEntries, eq(tables.journalEntries.fundId, fund.id)),
      ]);
      if (existingLines.length > 0 || existingHeaders.length > 0) {
        throw new LedgerError('OPENING_BALANCE_EXISTS');
      }

      const cashAcc = await w.ensureLedgerAccount({
        fundId: fund.id,
        type: 'asset_cash',
        headId: null,
        paymentMethodId: null,
        key: `${fund.id}:asset_cash:-`,
        name: `${fund.code} Cash`,
      });
      const openingAcc = await w.ensureLedgerAccount({
        fundId: fund.id,
        type: 'equity_opening',
        headId: null,
        paymentMethodId: null,
        key: `${fund.id}:equity_opening:-`,
        name: `${fund.code} Opening Equity`,
      });

      const entryId = ulid();
      await w.insert(tables.journalEntries, {
        id: entryId,
        type: 'opening_balance',
        status: 'draft',
        entryDate: input.entryDate,
        fiscalYear: fiscalYear(input.entryDate),
        fundId: fund.id,
        headId: null,
        subtypeId: null,
        donorId: null,
        paymentMethodId: null,
        amount: input.amount,
        isInKind: false,
        memo: input.memo,
        payerName: null,
        idempotencyKey: input.idempotencyKey,
        createdBy: ctx.user.id,
        actorUserId: ctx.actor.id,
        impersonationSessionId: ctx.impersonation?.id ?? null,
      });

      await w.insert(tables.journalLines, {
        id: ulid(),
        entryId,
        lineNo: 1,
        accountId: cashAcc.id,
        fundId: fund.id,
        headId: null,
        debit: input.amount,
        credit: 0,
        memo: input.memo,
      });
      await w.insert(tables.journalLines, {
        id: ulid(),
        entryId,
        lineNo: 2,
        accountId: openingAcc.id,
        fundId: fund.id,
        headId: null,
        debit: 0,
        credit: input.amount,
        memo: input.memo,
      });

      const posted = await w.update(tables.journalEntries, entryId, {
        status: 'posted',
        postedAt: now,
      });
      if (!posted) throw new LedgerError('NOT_FOUND');

      await audit(w, ctx, {
        action: 'opening_balance.post',
        entityType: 'journal_entry',
        entityId: posted.id,
        after: {
          fundId: fund.id,
          amount: input.amount,
          entryDate: input.entryDate,
          memo: input.memo,
        },
        ipAddress: opts.ipAddress,
        userAgent: opts.userAgent,
      });

      return {
        entryId: posted.id,
        fundId: fund.id,
        amount: posted.amount,
        entryDate: posted.entryDate,
        replay: false,
      };
    });

    return { ok: true, data };
  } catch (err) {
    return mapLedgerError(err);
  }
}

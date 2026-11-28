import { and, eq, inArray, type InferSelectModel } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps, type TenantWriter } from '@/db/repo';
import { fiscalYear, todayDhaka } from '@/lib/date';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, can, requireRole } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from './errors';
import {
  accountKey,
  DEFAULT_BACKDATE_DAYS,
  liquidAccountType,
  validateAttachments,
  type JournalEntryRow,
  type LedgerDeps,
  type PostEntryOpts,
} from './post';
import { attachmentInputSchema, entryDateSchema, idempotencyKeySchema, poishaAmountSchema, trimText } from './schemas';

const MS_PER_DAY = 86_400_000;
const LIQUID_ACCOUNT_TYPES = new Set(['asset_cash', 'asset_bank', 'asset_mobile']);
const PM_SORT_ORDER: Readonly<Record<PaymentMethodType, number>> = {
  cash: 0,
  bank: 1,
  bkash: 2,
  nagad: 3,
  bangla_qr: 4,
};

export type PaymentMethodType = 'cash' | 'bank' | 'bkash' | 'nagad' | 'bangla_qr';
export type LiquidAccountType = 'asset_cash' | 'asset_bank' | 'asset_mobile';
type FundRow = InferSelectModel<typeof tables.funds>;
type PaymentMethodRow = InferSelectModel<typeof tables.paymentMethods>;
type LedgerAccountRow = InferSelectModel<typeof tables.ledgerAccounts>;

const requiredId = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1, 'required')
  .refine((v) => v.length <= 64, 'tooLong');

const optionalNullableText = (max: number) =>
  z
    .string()
    .transform((v) => {
      const trimmed = trimText(v);
      return trimmed.length === 0 ? null : trimmed;
    })
    .refine((v) => v === null || v.length <= max, 'tooLong')
    .nullish()
    .transform((v) => v ?? null);

export const postCashMoveSchema = z
  .object({
    fundId: requiredId,
    fromPaymentMethodId: requiredId,
    toPaymentMethodId: requiredId,
    amount: poishaAmountSchema,
    entryDate: entryDateSchema.optional(),
    memo: optionalNullableText(500),
    idempotencyKey: idempotencyKeySchema.optional(),
    attachments: z.array(attachmentInputSchema).max(5, 'tooMany').default([]),
  })
  .superRefine((val, ctx) => {
    if (val.fromPaymentMethodId === val.toPaymentMethodId) {
      ctx.addIssue({ code: 'custom', path: ['toPaymentMethodId'], message: 'sameMethod' });
    }
  });

export type PostCashMoveInput = z.infer<typeof postCashMoveSchema>;

export interface PostCashMoveResultData {
  entry: JournalEntryRow;
  fromAccountId: string;
  toAccountId: string;
  replay: boolean;
}

export interface BankMovePaymentMethodDto {
  id: string;
  type: PaymentMethodType;
  label: string;
  accountNumber: string | null;
}

export interface BankMoveFundAccountDto {
  paymentMethodId: string | null;
  pmType: PaymentMethodType;
  accountType: LiquidAccountType;
  label: string;
  accountNumber: string | null;
  balance: number;
}

export interface BankMoveFundDto {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isDefault: boolean;
  isRestricted: boolean;
  allowOverdraft: boolean;
  cashBalance: number;
  totalLiquid: number;
  accounts: BankMoveFundAccountDto[];
}

export interface BankMoveItemDto {
  id: string;
  entryDate: string;
  createdAtMs: number;
  amount: number;
  memo: string | null;
  fundId: string | null;
  fundCode: string;
  fundName: string;
  fundNameBn: string | null;
  fromLabel: string;
  toLabel: string;
  fromType: PaymentMethodType;
  toType: PaymentMethodType;
  attachmentCount: number;
  creatorName: string;
  isReversed: boolean;
  canReverse: boolean;
}

export interface BankMoveWorkspaceDto {
  writable: boolean;
  today: string;
  minDate: string;
  backdateDays: number;
  funds: BankMoveFundDto[];
  paymentMethods: BankMovePaymentMethodDto[];
  recentMoves: BankMoveItemDto[];
}

function parseUtcDayMs(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

function readIntSetting(settings: Readonly<Record<string, unknown>>, key: string, fallback: number): number {
  const v = settings[key];
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : fallback;
}

function shiftEntryDate(ymd: string, deltaDays: number): string {
  const dt = new Date(parseUtcDayMs(ymd) + deltaDays * MS_PER_DAY);
  return [
    String(dt.getUTCFullYear()).padStart(4, '0'),
    String(dt.getUTCMonth() + 1).padStart(2, '0'),
    String(dt.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

function attachmentFingerprint(atts: readonly { r2Key: string; mime: string; sizeBytes: number }[]): string[] {
  return atts.map((a) => `${a.r2Key}|${a.mime}|${a.sizeBytes}`).sort();
}

function liquidKeyForMethod(fundId: string, pm: Pick<PaymentMethodRow, 'id' | 'type'>): {
  type: LiquidAccountType;
  paymentMethodId: string | null;
  key: string;
} {
  const type = liquidAccountType(pm.type);
  const paymentMethodId = type === 'asset_cash' ? null : pm.id;
  return {
    type,
    paymentMethodId,
    key: accountKey(fundId, type, null, paymentMethodId),
  };
}

async function ensureLiquidAccount(
  w: TenantWriter,
  fund: Pick<FundRow, 'id' | 'code'>,
  pm: Pick<PaymentMethodRow, 'id' | 'type' | 'label'>,
): Promise<LedgerAccountRow> {
  const spec = liquidKeyForMethod(fund.id, pm);
  return w.ensureLedgerAccount({
    fundId: fund.id,
    type: spec.type,
    headId: null,
    paymentMethodId: spec.paymentMethodId,
    key: spec.key,
    name: spec.type === 'asset_cash' ? `${fund.code} Cash` : `${fund.code} ${pm.label}`,
  });
}

/**
 * Posts an intra-fund cash/bank/mobile move (`cash_move`) inside a single `withWrite()` transaction
 * (LEDGER_RULES §5.10). Debits the destination liquid account and credits the source liquid account
 * within the same fund; leaves fund total liquid balance and income/expense totals unchanged.
 */
export async function postCashMove(
  ctx: Ctx,
  deps: LedgerDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<PostCashMoveResultData>> {
  const parsed = postCashMoveSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    assertWritable(ctx);
    requireRole(ctx, 'cashier');
    validateAttachments(ctx.tenant.id, input.attachments);

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    const data = await tdb.write(async (w): Promise<PostCashMoveResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const today = todayDhaka(now);
      const entryDate = input.entryDate ?? today;
      const fy = fiscalYear(entryDate);

      // Idempotency lookup (scoped to tenant via w.select, private to creator/actor)
      if (input.idempotencyKey) {
        const [existing] = await w.select(
          tables.journalEntries,
          eq(tables.journalEntries.idempotencyKey, input.idempotencyKey),
        );
        if (existing) {
          if (
            existing.createdBy !== ctx.user.id ||
            existing.actorUserId !== ctx.actor.id ||
            existing.status !== 'posted' ||
            existing.type !== 'cash_move'
          ) {
            throw new LedgerError('IDEMPOTENCY_CONFLICT');
          }
          if (
            existing.fundId !== input.fundId ||
            existing.headId !== null ||
            existing.paymentMethodId !== input.toPaymentMethodId ||
            existing.amount !== input.amount ||
            existing.isInKind !== false ||
            existing.memo !== (input.memo ?? null) ||
            (input.entryDate !== undefined && existing.entryDate !== input.entryDate)
          ) {
            throw new LedgerError('IDEMPOTENCY_CONFLICT');
          }

          const [fromPm, existingLines, existingAtts] = await Promise.all([
            w.get(tables.paymentMethods, input.fromPaymentMethodId),
            w.select(tables.journalLines, eq(tables.journalLines.entryId, existing.id)),
            w.select(
              tables.attachments,
              and(eq(tables.attachments.entityType, 'journal_entry'), eq(tables.attachments.entityId, existing.id)),
            ),
          ]);
          const drLine = existingLines.find((l) => l.debit > 0);
          const crLine = existingLines.find((l) => l.credit > 0);
          if (!fromPm || !drLine || !crLine) {
            throw new LedgerError('IDEMPOTENCY_CONFLICT');
          }
          const crAccount = await w.get(tables.ledgerAccounts, crLine.accountId);
          const expectedFromKey = liquidKeyForMethod(input.fundId, fromPm).key;
          if (!crAccount || crAccount.key !== expectedFromKey) {
            throw new LedgerError('IDEMPOTENCY_CONFLICT');
          }

          const left = attachmentFingerprint(existingAtts);
          const right = attachmentFingerprint(input.attachments);
          if (left.length !== right.length || !left.every((val, idx) => val === right[idx])) {
            throw new LedgerError('IDEMPOTENCY_CONFLICT');
          }

          return {
            entry: existing,
            fromAccountId: crLine.accountId,
            toAccountId: drLine.accountId,
            replay: true,
          };
        }
      }

      // Business-date bounds & period locks
      const diffDays = (parseUtcDayMs(today) - parseUtcDayMs(entryDate)) / MS_PER_DAY;
      if (diffDays < 0) throw new LedgerError('FUTURE_DATE');
      const backdateDays = readIntSetting(tenantMeta.settings, 'backdateDays', DEFAULT_BACKDATE_DAYS);
      if (diffDays > backdateDays) throw new LedgerError('BACKDATE_EXCEEDED');

      const [locked] = await w.select(tables.periodLocks, eq(tables.periodLocks.period, entryDate.slice(0, 7)));
      if (locked) throw new LedgerError('PERIOD_LOCKED');

      // Verify active fund and both active liquid payment methods belong to this tenant
      const fund = await w.require(tables.funds, input.fundId);
      if (!fund.isActive) throw new LedgerError('FUND_INACTIVE');

      const fromMethod = await w.require(tables.paymentMethods, input.fromPaymentMethodId);
      if (!fromMethod.isActive) throw new LedgerError('PAYMENT_METHOD_INACTIVE');

      const toMethod = await w.require(tables.paymentMethods, input.toPaymentMethodId);
      if (!toMethod.isActive) throw new LedgerError('PAYMENT_METHOD_INACTIVE');

      // Ensure both liquid accounts in the same fund and confirm they are distinct
      const [fromAccount, toAccount] = await Promise.all([
        ensureLiquidAccount(w, fund, fromMethod),
        ensureLiquidAccount(w, fund, toMethod),
      ]);
      if (fromAccount.id === toAccount.id) {
        throw new LedgerError('CASH_MOVE_INVALID');
      }

      const idemKey = input.idempotencyKey ?? ulid();
      const entryId = ulid();

      await w.insert(tables.journalEntries, {
        id: entryId,
        type: 'cash_move',
        status: 'draft',
        entryDate,
        fiscalYear: fy,
        fundId: fund.id,
        headId: null,
        subtypeId: null,
        donorId: null,
        paymentMethodId: toMethod.id,
        amount: input.amount,
        isInKind: false,
        memo: input.memo,
        payerName: null,
        reversesEntryId: null,
        reversalReason: null,
        idempotencyKey: idemKey,
        createdBy: ctx.user.id,
        actorUserId: ctx.actor.id,
        impersonationSessionId: null, // ctx.impersonation is always null until P11
        postedAt: null,
        createdAt: now,
      });

      const lines = [
        { lineNo: 1, accountId: toAccount.id, fundId: toAccount.fundId, headId: null, debit: input.amount, credit: 0, memo: null },
        { lineNo: 2, accountId: fromAccount.id, fundId: fromAccount.fundId, headId: null, debit: 0, credit: input.amount, memo: null },
      ];
      for (const line of lines) {
        await w.insert(tables.journalLines, {
          id: ulid(),
          entryId,
          ...line,
        });
      }

      // Triggers enforce LEDGER:CASH_MOVE_INVALID (I1/I2/§5.10) and LEDGER:NEGATIVE_BALANCE (I6)
      const posted = await w.update(tables.journalEntries, entryId, { status: 'posted', postedAt: now });
      if (!posted) throw new Error('posted cash_move entry missing after update');

      for (const att of input.attachments) {
        await w.insert(tables.attachments, {
          id: ulid(),
          entityType: 'journal_entry',
          entityId: posted.id,
          r2Key: att.r2Key,
          mime: att.mime,
          sizeBytes: att.sizeBytes,
          width: att.width ?? null,
          height: att.height ?? null,
          uploadedBy: ctx.actor.id,
          createdAt: now,
        });
      }

      await audit(w, ctx, {
        action: 'cash_move.post',
        entityType: 'journal_entry',
        entityId: posted.id,
        before: null,
        after: {
          type: posted.type,
          entryDate: posted.entryDate,
          fiscalYear: posted.fiscalYear,
          fundId: posted.fundId,
          fromPaymentMethodId: fromMethod.id,
          toPaymentMethodId: toMethod.id,
          fromAccountId: fromAccount.id,
          toAccountId: toAccount.id,
          amount: posted.amount,
          attachmentCount: input.attachments.length,
          idempotencyKey: posted.idempotencyKey,
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return {
        entry: posted,
        fromAccountId: fromAccount.id,
        toAccountId: toAccount.id,
        replay: false,
      };
    });

    return { ok: true, data };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'cash_move.post',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/**
 * Loads the `/t/[slug]/bank` workspace for `cashier` / `inst_admin`:
 * active funds with per-account liquid balances (Cash box + each Bank/MFS account + totalLiquid),
 * active liquid payment methods, recent `cash_move` entries with `fromLabel`/`toLabel`/attachments/reversal state,
 * and Asia/Dhaka date bounds (`today`, `minDate`).
 */
export async function getBankMoveWorkspace(
  ctx: Ctx,
  deps: TenantDbDeps,
  now: Date = new Date(),
): Promise<BankMoveWorkspaceDto> {
  requireRole(ctx, 'cashier');

  const tdb = createTenantDb(ctx, deps);
  const [tenantMeta, rawFunds, rawPms, rawAccounts, rawMoves, members] = await Promise.all([
    tdb.tenantMeta(),
    tdb.select(tables.funds),
    tdb.select(tables.paymentMethods),
    tdb.select(tables.ledgerAccounts),
    tdb.select(
      tables.journalEntries,
      and(eq(tables.journalEntries.type, 'cash_move'), eq(tables.journalEntries.status, 'posted')),
    ),
    tdb.listTenantMembers(),
  ]);

  const today = todayDhaka(now);
  const backdateDays = readIntSetting(tenantMeta.settings, 'backdateDays', DEFAULT_BACKDATE_DAYS);
  const minDate = shiftEntryDate(today, -backdateDays);

  const activePaymentMethods: BankMovePaymentMethodDto[] = rawPms
    .filter((pm) => pm.isActive)
    .sort((a, b) => PM_SORT_ORDER[a.type] - PM_SORT_ORDER[b.type] || a.label.localeCompare(b.label))
    .map((pm) => ({
      id: pm.id,
      type: pm.type,
      label: pm.label,
      accountNumber: pm.accountNumber,
    }));

  const pmMap = new Map(rawPms.map((pm) => [pm.id, pm]));
  const primaryCashPm = activePaymentMethods.find((pm) => pm.type === 'cash') ?? rawPms.find((pm) => pm.type === 'cash') ?? null;
  const nonCashActivePms = activePaymentMethods.filter((pm) => pm.type !== 'cash');

  const liquidAccounts = rawAccounts.filter(
    (a): a is LedgerAccountRow & { type: LiquidAccountType } => LIQUID_ACCOUNT_TYPES.has(a.type),
  );
  const accountMap = new Map(rawAccounts.map((a) => [a.id, a]));
  const accountsByFund = new Map<string, (LedgerAccountRow & { type: LiquidAccountType })[]>();
  for (const acc of liquidAccounts) {
    const arr = accountsByFund.get(acc.fundId) ?? [];
    arr.push(acc);
    accountsByFund.set(acc.fundId, arr);
  }

  const funds: BankMoveFundDto[] = rawFunds
    .filter((f) => f.isActive)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((f) => {
      const fundAccs = accountsByFund.get(f.id) ?? [];
      const cashAcc = fundAccs.find((a) => a.type === 'asset_cash');
      const cashBalance = cashAcc?.balance ?? 0;

      const byPmId = new Map<string, LedgerAccountRow & { type: LiquidAccountType }>();
      for (const acc of fundAccs) {
        if (acc.paymentMethodId) byPmId.set(acc.paymentMethodId, acc);
      }

      const accounts: BankMoveFundAccountDto[] = [
        {
          paymentMethodId: primaryCashPm?.id ?? null,
          pmType: 'cash',
          accountType: 'asset_cash',
          label: primaryCashPm?.label ?? 'Cash',
          accountNumber: null,
          balance: cashBalance,
        },
        ...nonCashActivePms.map((pm) => ({
          paymentMethodId: pm.id,
          pmType: pm.type,
          accountType: liquidAccountType(pm.type),
          label: pm.label,
          accountNumber: pm.accountNumber,
          balance: byPmId.get(pm.id)?.balance ?? 0,
        })),
      ];

      let totalLiquid = 0;
      for (const acc of fundAccs) {
        totalLiquid += acc.balance;
      }

      return {
        id: f.id,
        code: f.code,
        name: f.name,
        nameBn: f.nameBn,
        isDefault: f.isDefault,
        isRestricted: f.isRestricted,
        allowOverdraft: f.allowOverdraft,
        cashBalance,
        totalLiquid,
        accounts,
      };
    });

  const sortedMoves = [...rawMoves]
    .sort(
      (a, b) =>
        b.entryDate.localeCompare(a.entryDate) ||
        b.createdAt.getTime() - a.createdAt.getTime() ||
        b.id.localeCompare(a.id),
    )
    .slice(0, 30);

  if (sortedMoves.length === 0) {
    return {
      writable: ctx.writable,
      today,
      minDate,
      backdateDays,
      funds,
      paymentMethods: activePaymentMethods,
      recentMoves: [],
    };
  }

  const moveIds = sortedMoves.map((m) => m.id);
  const [moveLines, moveAttachments, reversals] = await Promise.all([
    tdb.select(tables.journalLines, inArray(tables.journalLines.entryId, moveIds)),
    tdb.select(
      tables.attachments,
      and(eq(tables.attachments.entityType, 'journal_entry'), inArray(tables.attachments.entityId, moveIds)),
    ),
    tdb.select(
      tables.journalEntries,
      and(eq(tables.journalEntries.type, 'reversal'), inArray(tables.journalEntries.reversesEntryId, moveIds)),
    ),
  ]);

  const fundMap = new Map(rawFunds.map((f) => [f.id, f]));
  const memberNameMap = new Map(members.map((m) => [m.userId, m.name]));
  const linesByEntry = new Map<string, typeof moveLines>();
  for (const line of moveLines) {
    const arr = linesByEntry.get(line.entryId) ?? [];
    arr.push(line);
    linesByEntry.set(line.entryId, arr);
  }

  const attachmentCountByEntry = new Map<string, number>();
  for (const att of moveAttachments) {
    attachmentCountByEntry.set(att.entityId, (attachmentCountByEntry.get(att.entityId) ?? 0) + 1);
  }

  const reversedSet = new Set(reversals.map((r) => r.reversesEntryId).filter((v): v is string => !!v));

  const resolveAccountInfo = (accountId: string | undefined): { label: string; type: PaymentMethodType } => {
    const acc = accountId ? accountMap.get(accountId) : undefined;
    if (!acc) return { label: '—', type: 'cash' };
    if (acc.type === 'asset_cash') {
      return { label: primaryCashPm?.label ?? acc.name, type: 'cash' };
    }
    const pm = acc.paymentMethodId ? pmMap.get(acc.paymentMethodId) : undefined;
    return {
      label: pm?.label ?? acc.name,
      type: pm?.type ?? (acc.type === 'asset_bank' ? 'bank' : 'bkash'),
    };
  };

  const recentMoves: BankMoveItemDto[] = sortedMoves.map((m) => {
    const lines = linesByEntry.get(m.id) ?? [];
    const drLine = lines.find((l) => l.debit > 0);
    const crLine = lines.find((l) => l.credit > 0);
    const fromInfo = resolveAccountInfo(crLine?.accountId);
    const toInfo = resolveAccountInfo(drLine?.accountId);
    const fund = m.fundId ? fundMap.get(m.fundId) : undefined;
    const isReversed = reversedSet.has(m.id);
    const canReverse =
      ctx.writable &&
      !isReversed &&
      can(ctx, 'entry.reverse', { createdBy: m.createdBy, postedAt: m.postedAt ?? undefined }, now);

    return {
      id: m.id,
      entryDate: m.entryDate,
      createdAtMs: m.createdAt.getTime(),
      amount: m.amount,
      memo: m.memo,
      fundId: m.fundId,
      fundCode: fund?.code ?? '',
      fundName: fund?.name ?? '',
      fundNameBn: fund?.nameBn ?? null,
      fromLabel: fromInfo.label,
      toLabel: toInfo.label,
      fromType: fromInfo.type,
      toType: toInfo.type,
      attachmentCount: attachmentCountByEntry.get(m.id) ?? 0,
      creatorName: memberNameMap.get(m.createdBy) ?? '',
      isReversed,
      canReverse,
    };
  });

  return {
    writable: ctx.writable,
    today,
    minDate,
    backdateDays,
    funds,
    paymentMethods: activePaymentMethods,
    recentMoves,
  };
}

import { and, eq, type InferSelectModel } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps, type TenantWriter } from '@/db/repo';
import { fiscalYear, todayDhaka } from '@/lib/date';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from './errors';
import { accountKey, DEFAULT_BACKDATE_DAYS, liquidAccountType, type JournalEntryRow } from './post';
import { entryDateSchema, idempotencyKeySchema, poishaAmountSchema, trimText } from './schemas';

const MS_PER_DAY = 86_400_000;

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

export type InterfundTransferRow = InferSelectModel<typeof tables.interfundTransfers>;
export type FundRow = InferSelectModel<typeof tables.funds>;
export type PaymentMethodRow = InferSelectModel<typeof tables.paymentMethods>;
export type LedgerAccountRow = InferSelectModel<typeof tables.ledgerAccounts>;

const LIQUID_TYPES = new Set(['asset_cash', 'asset_bank', 'asset_mobile']);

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

const reasonSchema = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 5, 'reasonTooShort')
  .refine((v) => v.length <= 300, 'tooLong');

const decisionNoteRequiredSchema = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 5, 'decisionNoteTooShort')
  .refine((v) => v.length <= 300, 'tooLong');

export const requestTransferSchema = z.object({
  fromFundId: requiredId,
  toFundId: requiredId,
  fromPaymentMethodId: requiredId,
  toPaymentMethodId: requiredId,
  amount: poishaAmountSchema,
  entryDate: entryDateSchema.optional(),
  reason: reasonSchema,
  tamleekNote: optionalNullableText(1000),
  tamleekAttachmentId: optionalNullableText(64),
  idempotencyKey: idempotencyKeySchema.optional(),
});

export const approveTransferSchema = z.object({
  transferId: requiredId,
  decisionNote: optionalNullableText(300),
});

export const rejectTransferSchema = z.object({
  transferId: requiredId,
  decisionNote: decisionNoteRequiredSchema,
});

export interface TransferMetaOpts {
  now?: Date;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface CancelTransferResultData {
  transferId: string;
  status: 'cancelled';
}

export interface RequestTransferResultData {
  transfer: InterfundTransferRow;
  entry: JournalEntryRow | null;
  mode: 'direct' | 'pending_approval';
  replay: boolean;
}

export interface ApproveTransferResultData {
  transfer: InterfundTransferRow;
  entry: JournalEntryRow;
  approvalMode: 'direct' | 'maker_checker' | 'solo_admin';
}

export interface RejectTransferResultData {
  transferId: string;
  status: 'rejected';
  decisionNote: string;
}

export interface TransferFundOptionDto {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isDefault: boolean;
  isRestricted: boolean;
  allowOverdraft: boolean;
  isActive: boolean;
  totalLiquidBalance: number;
}

export interface TransferPaymentMethodOptionDto {
  id: string;
  type: 'cash' | 'bank' | 'bkash' | 'nagad' | 'bangla_qr';
  label: string;
  isActive: boolean;
}

export interface TransferAccountBalanceDto {
  accountId: string;
  fundId: string;
  paymentMethodId: string | null;
  type: 'asset_cash' | 'asset_bank' | 'asset_mobile';
  name: string;
  balance: number;
}

export interface TransferAttachmentOptionDto {
  id: string;
  r2Key: string;
  mime: string;
  sizeBytes: number;
  createdAt: string;
}

export interface TransferItemDto {
  id: string;
  fromFundId: string;
  fromFundCode: string;
  fromFundName: string;
  fromFundNameBn: string | null;
  fromFundRestricted: boolean;
  toFundId: string;
  toFundCode: string;
  toFundName: string;
  toFundNameBn: string | null;
  fromAccountId: string;
  fromAccountLabel: string;
  toAccountId: string;
  toAccountLabel: string;
  amount: number;
  reason: string;
  tamleekNote: string | null;
  tamleekAttachmentId: string | null;
  approvalMode: 'direct' | 'maker_checker' | 'solo_admin' | null;
  status: 'pending_approval' | 'posted' | 'rejected' | 'cancelled';
  requestedBy: string;
  requesterName: string;
  approvedBy: string | null;
  approverName: string | null;
  adminCountAtApproval: number | null;
  decisionNote: string | null;
  entryId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface TransfersPageDataDto {
  tenantId: string;
  writable: boolean;
  currentUserId: string;
  today: string;
  minDate: string;
  activeAdminCount: number;
  funds: TransferFundOptionDto[];
  paymentMethods: TransferPaymentMethodOptionDto[];
  accountBalances: TransferAccountBalanceDto[];
  attachments: TransferAttachmentOptionDto[];
  transfers: TransferItemDto[];
}

function zodFieldErrors(err: z.ZodError): Record<string, string[]> {
  return { ...z.flattenError(err).fieldErrors } as Record<string, string[]>;
}

async function ensureLiquidAccount(
  w: TenantWriter,
  fund: Pick<FundRow, 'id' | 'code'>,
  pm: Pick<PaymentMethodRow, 'id' | 'type' | 'label'>,
): Promise<LedgerAccountRow> {
  const liqType = liquidAccountType(pm.type);
  const liqPmId = liqType === 'asset_cash' ? null : pm.id;
  return w.ensureLedgerAccount({
    fundId: fund.id,
    type: liqType,
    headId: null,
    paymentMethodId: liqPmId,
    key: accountKey(fund.id, liqType, null, liqPmId),
    name: liqType === 'asset_cash' ? `${fund.code} Cash` : `${fund.code} ${pm.label}`,
  });
}

async function postTransferJournalEntry(
  w: TenantWriter,
  ctx: Ctx,
  params: {
    entryDate: string;
    amount: number;
    reason: string;
    fromFund: Pick<FundRow, 'id' | 'code'>;
    toFund: Pick<FundRow, 'id' | 'code'>;
    fromAccount: Pick<LedgerAccountRow, 'id' | 'fundId'>;
    toAccount: Pick<LedgerAccountRow, 'id' | 'fundId'>;
    idempotencyKey: string;
    now: Date;
  },
): Promise<JournalEntryRow> {
  const { entryDate, amount, reason, fromFund, toFund, fromAccount, toAccount, idempotencyKey, now } = params;
  const [fromInterfund, toInterfund] = await Promise.all([
    w.ensureLedgerAccount({
      fundId: fromFund.id,
      type: 'equity_interfund',
      headId: null,
      paymentMethodId: null,
      key: accountKey(fromFund.id, 'equity_interfund', null, null),
      name: `${fromFund.code} Interfund`,
    }),
    w.ensureLedgerAccount({
      fundId: toFund.id,
      type: 'equity_interfund',
      headId: null,
      paymentMethodId: null,
      key: accountKey(toFund.id, 'equity_interfund', null, null),
      name: `${toFund.code} Interfund`,
    }),
  ]);

  const entryId = ulid();
  await w.insert(tables.journalEntries, {
    id: entryId,
    type: 'transfer',
    status: 'draft',
    entryDate,
    fiscalYear: fiscalYear(entryDate),
    fundId: null,
    headId: null,
    subtypeId: null,
    donorId: null,
    paymentMethodId: null,
    amount: amount * 2,
    isInKind: false,
    memo: reason,
    payerName: null,
    reversesEntryId: null,
    reversalReason: null,
    idempotencyKey,
    createdBy: ctx.user.id,
    actorUserId: ctx.actor.id,
    impersonationSessionId: ctx.impersonation?.id ?? null,
    postedAt: null,
    createdAt: now,
  });

  // LEDGER_RULES §5.3: Dr asset(TO), Dr equity_interfund(FROM), Cr asset(FROM), Cr equity_interfund(TO)
  const lines = [
    { lineNo: 1, accountId: toAccount.id, fundId: toFund.id, headId: null, debit: amount, credit: 0, memo: null },
    { lineNo: 2, accountId: fromInterfund.id, fundId: fromFund.id, headId: null, debit: amount, credit: 0, memo: null },
    { lineNo: 3, accountId: fromAccount.id, fundId: fromFund.id, headId: null, debit: 0, credit: amount, memo: null },
    { lineNo: 4, accountId: toInterfund.id, fundId: toFund.id, headId: null, debit: 0, credit: amount, memo: null },
  ];

  for (const line of lines) {
    await w.insert(tables.journalLines, {
      id: ulid(),
      entryId,
      ...line,
    });
  }

  const posted = await w.update(tables.journalEntries, entryId, { status: 'posted', postedAt: now });
  if (!posted) throw new Error('posted transfer entry missing after update');
  return posted;
}

/**
 * Loads all data needed by the `/t/[slug]/transfers` page (`transfer.manage` / `inst_admin` only).
 */
export async function listTransfersData(
  ctx: Ctx,
  deps: TenantDbDeps,
  now: Date = new Date(),
): Promise<TransfersPageDataDto> {
  requireCan(ctx, 'transfer.manage', {}, now);
  const tdb = createTenantDb(ctx, deps);

  const [tenantMeta, rawFunds, rawPms, rawAccounts, rawTransfers, members, rawAttachments] = await Promise.all([
    tdb.tenantMeta(),
    tdb.select(tables.funds),
    tdb.select(tables.paymentMethods),
    tdb.select(tables.ledgerAccounts),
    tdb.select(tables.interfundTransfers),
    tdb.listTenantMembers(),
    tdb.select(tables.attachments),
  ]);

  const liquidAccounts = rawAccounts.filter(
    (a): a is LedgerAccountRow & { type: 'asset_cash' | 'asset_bank' | 'asset_mobile' } => LIQUID_TYPES.has(a.type),
  );

  const liquidByFund = new Map<string, number>();
  for (const acc of liquidAccounts) {
    liquidByFund.set(acc.fundId, (liquidByFund.get(acc.fundId) ?? 0) + acc.balance);
  }

  const funds: TransferFundOptionDto[] = [...rawFunds]
    .sort(
      (a, b) =>
        Number(b.isActive) - Number(a.isActive) ||
        Number(b.isDefault) - Number(a.isDefault) ||
        a.sortOrder - b.sortOrder ||
        a.code.localeCompare(b.code),
    )
    .map((f) => ({
      id: f.id,
      code: f.code,
      name: f.name,
      nameBn: f.nameBn,
      isDefault: f.isDefault,
      isRestricted: f.isRestricted,
      allowOverdraft: f.allowOverdraft,
      isActive: f.isActive,
      totalLiquidBalance: liquidByFund.get(f.id) ?? 0,
    }));

  const paymentMethods: TransferPaymentMethodOptionDto[] = [...rawPms]
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.label.localeCompare(b.label))
    .map((pm) => ({
      id: pm.id,
      type: pm.type,
      label: pm.label,
      isActive: pm.isActive,
    }));

  const accountBalances: TransferAccountBalanceDto[] = liquidAccounts.map((a) => ({
    accountId: a.id,
    fundId: a.fundId,
    paymentMethodId: a.paymentMethodId,
    type: a.type,
    name: a.name,
    balance: a.balance,
  }));

  const fundMap = new Map(rawFunds.map((f) => [f.id, f]));
  const pmMap = new Map(rawPms.map((p) => [p.id, p]));
  const cashPm = rawPms.find((p) => p.type === 'cash' && p.isActive) ?? rawPms.find((p) => p.type === 'cash');
  const accountMap = new Map(rawAccounts.map((a) => [a.id, a]));
  const memberNameMap = new Map(members.map((m) => [m.userId, m.name]));

  const resolveAccountLabel = (accountId: string): string => {
    const acc = accountMap.get(accountId);
    if (!acc) return '';
    if (acc.paymentMethodId) return pmMap.get(acc.paymentMethodId)?.label ?? acc.name;
    if (acc.type === 'asset_cash' && cashPm) return cashPm.label;
    return acc.name;
  };

  const transfers: TransferItemDto[] = [...rawTransfers]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
    .map((t) => {
      const ff = fundMap.get(t.fromFundId);
      const tf = fundMap.get(t.toFundId);
      return {
        id: t.id,
        fromFundId: t.fromFundId,
        fromFundCode: ff?.code ?? '',
        fromFundName: ff?.name ?? '',
        fromFundNameBn: ff?.nameBn ?? null,
        fromFundRestricted: ff?.isRestricted ?? false,
        toFundId: t.toFundId,
        toFundCode: tf?.code ?? '',
        toFundName: tf?.name ?? '',
        toFundNameBn: tf?.nameBn ?? null,
        fromAccountId: t.fromAccountId,
        fromAccountLabel: resolveAccountLabel(t.fromAccountId),
        toAccountId: t.toAccountId,
        toAccountLabel: resolveAccountLabel(t.toAccountId),
        amount: t.amount,
        reason: t.reason,
        tamleekNote: t.tamleekNote,
        tamleekAttachmentId: t.tamleekAttachmentId,
        approvalMode: t.approvalMode,
        status: t.status,
        requestedBy: t.requestedBy,
        requesterName: memberNameMap.get(t.requestedBy) ?? '',
        approvedBy: t.approvedBy,
        approverName: t.approvedBy ? (memberNameMap.get(t.approvedBy) ?? '') : null,
        adminCountAtApproval: t.adminCountAtApproval,
        decisionNote: t.decisionNote,
        entryId: t.entryId,
        createdAt: t.createdAt.toISOString(),
        decidedAt: t.decidedAt ? t.decidedAt.toISOString() : null,
      };
    });

  const attachments: TransferAttachmentOptionDto[] = [...rawAttachments]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
    .map((a) => ({
      id: a.id,
      r2Key: a.r2Key,
      mime: a.mime,
      sizeBytes: a.sizeBytes,
      createdAt: a.createdAt.toISOString(),
    }));

  const activeAdminCount = members.filter((m) => m.role === 'inst_admin' && m.status === 'active').length;
  const today = todayDhaka(now);
  const backdateDays = readIntSetting(tenantMeta.settings, 'backdateDays', DEFAULT_BACKDATE_DAYS);

  return {
    tenantId: ctx.tenant.id,
    writable: ctx.writable,
    currentUserId: ctx.user.id,
    today,
    minDate: shiftEntryDate(today, -backdateDays),
    activeAdminCount,
    funds,
    paymentMethods,
    accountBalances,
    attachments,
    transfers,
  };
}

/**
 * Creates an inter-fund transfer request.
 * - Unrestricted source fund (`is_restricted = false`): inserts `pending_approval` and posts immediately in the same
 *   write transaction with `approval_mode = 'direct'` (LEDGER_RULES §5.3 & `ift_insert_pending_only`).
 * - Restricted source fund (`is_restricted = true`): requires Tamleek/Hilla note (>= 10 trimmed chars) and leaves
 *   the transfer in `pending_approval` for `approvePendingTransfer` (`solo_admin` or `maker_checker`).
 */
export async function requestOrPostTransfer(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: TransferMetaOpts = {},
): Promise<ActionResult<RequestTransferResultData>> {
  const parsed = requestTransferSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: zodFieldErrors(parsed.error) };
  }
  const input = parsed.data;
  const now = meta.now ?? new Date();

  try {
    requireCan(ctx, 'transfer.manage', {}, now);
    assertWritable(ctx);
    if (input.fromFundId === input.toFundId) {
      throw new LedgerError('INVALID_INPUT', { toFundId: ['sameFund'] });
    }

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    const data = await tdb.write(async (w): Promise<RequestTransferResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const today = todayDhaka(now);
      const entryDate = input.entryDate ?? today;
      const diffDays = (parseUtcDayMs(today) - parseUtcDayMs(entryDate)) / MS_PER_DAY;
      if (diffDays < 0) throw new LedgerError('FUTURE_DATE');
      const backdateDays = readIntSetting(tenantMeta.settings, 'backdateDays', DEFAULT_BACKDATE_DAYS);
      if (diffDays > backdateDays) throw new LedgerError('BACKDATE_EXCEEDED');

      const fromFund = await w.require(tables.funds, input.fromFundId);
      if (!fromFund.isActive) throw new LedgerError('FUND_INACTIVE');
      const toFund = await w.require(tables.funds, input.toFundId);
      if (!toFund.isActive) throw new LedgerError('FUND_INACTIVE');

      const fromPm = await w.require(tables.paymentMethods, input.fromPaymentMethodId);
      if (!fromPm.isActive) throw new LedgerError('PAYMENT_METHOD_INACTIVE');
      const toPm = await w.require(tables.paymentMethods, input.toPaymentMethodId);
      if (!toPm.isActive) throw new LedgerError('PAYMENT_METHOD_INACTIVE');

      if (input.tamleekAttachmentId) {
        await w.require(tables.attachments, input.tamleekAttachmentId);
      }

      const cleanTamleek = input.tamleekNote ? trimText(input.tamleekNote) : '';
      if (fromFund.isRestricted) {
        if (cleanTamleek.length < 10) {
          throw new LedgerError('TAMLEEK_REQUIRED', { tamleekNote: ['tamleekTooShort'] });
        }
      } else if (cleanTamleek.length > 0 && cleanTamleek.length < 10) {
        throw new LedgerError('INVALID_INPUT', { tamleekNote: ['tamleekTooShort'] });
      }

      // Idempotency check for both direct and restricted transfers
      if (input.idempotencyKey) {
        const expectedFromType = liquidAccountType(fromPm.type);
        const expectedToType = liquidAccountType(toPm.type);
        const expectedFromKey = accountKey(
          fromFund.id,
          expectedFromType,
          null,
          expectedFromType === 'asset_cash' ? null : fromPm.id,
        );
        const expectedToKey = accountKey(
          toFund.id,
          expectedToType,
          null,
          expectedToType === 'asset_cash' ? null : toPm.id,
        );

        const [existingTransfer] = await w.select(
          tables.interfundTransfers,
          eq(tables.interfundTransfers.idempotencyKey, input.idempotencyKey),
        );
        if (existingTransfer) {
          if (existingTransfer.requestedBy !== ctx.user.id) {
            throw new LedgerError('IDEMPOTENCY_CONFLICT');
          }
          const [fromAcc, toAcc] = await Promise.all([
            w.require(tables.ledgerAccounts, existingTransfer.fromAccountId),
            w.require(tables.ledgerAccounts, existingTransfer.toAccountId),
          ]);
          const existingEntry = existingTransfer.entryId
            ? await w.get(tables.journalEntries, existingTransfer.entryId)
            : null;
          if (
            existingTransfer.fromFundId !== input.fromFundId ||
            existingTransfer.toFundId !== input.toFundId ||
            fromAcc.key !== expectedFromKey ||
            toAcc.key !== expectedToKey ||
            existingTransfer.amount !== input.amount ||
            existingTransfer.reason !== input.reason ||
            (existingTransfer.tamleekNote ?? null) !== (fromFund.isRestricted ? cleanTamleek : null) ||
            (existingTransfer.tamleekAttachmentId ?? null) !== (input.tamleekAttachmentId ?? null) ||
            (!fromFund.isRestricted && existingEntry?.entryDate !== entryDate)
          ) {
            throw new LedgerError('IDEMPOTENCY_CONFLICT');
          }
          return {
            transfer: existingTransfer,
            entry: existingEntry,
            mode: fromFund.isRestricted ? 'pending_approval' : 'direct',
            replay: true,
          };
        }

        const [existingEntry] = await w.select(
          tables.journalEntries,
          eq(tables.journalEntries.idempotencyKey, input.idempotencyKey),
        );
        if (existingEntry) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
      }

      if (!fromFund.isRestricted) {
        const [locked] = await w.select(tables.periodLocks, eq(tables.periodLocks.period, entryDate.slice(0, 7)));
        if (locked) throw new LedgerError('PERIOD_LOCKED');
      }

      const fromAccount = await ensureLiquidAccount(w, fromFund, fromPm);
      const toAccount = await ensureLiquidAccount(w, toFund, toPm);

      const transferId = ulid();
      // Trigger `ift_insert_pending_only` requires every row to start as `pending_approval` with NULL approval fields
      const inserted = await w.insert(tables.interfundTransfers, {
        id: transferId,
        fromFundId: fromFund.id,
        toFundId: toFund.id,
        fromAccountId: fromAccount.id,
        toAccountId: toAccount.id,
        amount: input.amount,
        reason: input.reason,
        tamleekNote: fromFund.isRestricted ? cleanTamleek : null,
        tamleekAttachmentId: input.tamleekAttachmentId,
        approvalMode: null,
        status: 'pending_approval',
        requestedBy: ctx.user.id,
        approvedBy: null,
        adminCountAtApproval: null,
        decisionNote: null,
        entryId: null,
        idempotencyKey: input.idempotencyKey ?? null,
        createdAt: now,
        decidedAt: null,
      });

      if (!fromFund.isRestricted) {
        const activeAdmins = await w.select(
          tables.memberships,
          and(eq(tables.memberships.role, 'inst_admin'), eq(tables.memberships.status, 'active')),
        );
        const adminCount = activeAdmins.length;
        if (!activeAdmins.some((m) => m.userId === ctx.user.id)) {
          throw new LedgerError('APPROVER_NOT_ADMIN');
        }

        const postedEntry = await postTransferJournalEntry(w, ctx, {
          entryDate,
          amount: input.amount,
          reason: input.reason,
          fromFund,
          toFund,
          fromAccount,
          toAccount,
          idempotencyKey: input.idempotencyKey ?? `ift:${transferId}`,
          now,
        });

        const postedTransfer = await w.update(tables.interfundTransfers, inserted.id, {
          status: 'posted',
          approvalMode: 'direct',
          approvedBy: ctx.user.id,
          adminCountAtApproval: adminCount,
          entryId: postedEntry.id,
          decidedAt: now,
        });
        if (!postedTransfer) throw new LedgerError('NOT_FOUND');

        await audit(w, ctx, {
          action: 'transfer.direct.post',
          entityType: 'interfund_transfer',
          entityId: postedTransfer.id,
          before: null,
          after: {
            fromFundId: fromFund.id,
            toFundId: toFund.id,
            fromAccountId: fromAccount.id,
            toAccountId: toAccount.id,
            amount: input.amount,
            entryId: postedEntry.id,
            entryDate,
            approvalMode: 'direct',
            adminCountAtApproval: adminCount,
            reason: input.reason,
          },
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
        });

        return { transfer: postedTransfer, entry: postedEntry, mode: 'direct', replay: false };
      }

      await audit(w, ctx, {
        action: 'transfer.request',
        entityType: 'interfund_transfer',
        entityId: inserted.id,
        before: null,
        after: {
          fromFundId: fromFund.id,
          toFundId: toFund.id,
          fromAccountId: fromAccount.id,
          toAccountId: toAccount.id,
          amount: input.amount,
          reason: input.reason,
          tamleekAttachmentId: inserted.tamleekAttachmentId,
          status: 'pending_approval',
        },
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });

      return { transfer: inserted, entry: null, mode: 'pending_approval', replay: false };
    });

    return { ok: true, data };
  } catch (err) {
    return mapLedgerError(err);
  }
}

/**
 * Approves and posts a `pending_approval` inter-fund transfer.
 * Enforces live `inst_admin` count snapshot, `maker_checker` (approver !== requester when >= 2 admins),
 * `solo_admin` (when === 1 admin), and posts the 4-line `transfer` entry atomically.
 */
export async function approvePendingTransfer(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: TransferMetaOpts = {},
): Promise<ActionResult<ApproveTransferResultData>> {
  const parsed = approveTransferSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: zodFieldErrors(parsed.error) };
  }
  const input = parsed.data;
  const now = meta.now ?? new Date();

  try {
    requireCan(ctx, 'transfer.manage', {}, now);
    assertWritable(ctx);

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    const data = await tdb.write(async (w): Promise<ApproveTransferResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const t = await w.require(tables.interfundTransfers, input.transferId);
      if (t.status !== 'pending_approval') {
        throw new LedgerError('TRANSFER_STATE');
      }

      const fromFund = await w.require(tables.funds, t.fromFundId);
      if (!fromFund.isActive) throw new LedgerError('FUND_INACTIVE');
      const toFund = await w.require(tables.funds, t.toFundId);
      if (!toFund.isActive) throw new LedgerError('FUND_INACTIVE');

      const fromAccount = await w.require(tables.ledgerAccounts, t.fromAccountId);
      const toAccount = await w.require(tables.ledgerAccounts, t.toAccountId);

      const activeAdmins = await w.select(
        tables.memberships,
        and(eq(tables.memberships.role, 'inst_admin'), eq(tables.memberships.status, 'active')),
      );
      const adminCount = activeAdmins.length;
      if (!activeAdmins.some((m) => m.userId === ctx.user.id)) {
        throw new LedgerError('APPROVER_NOT_ADMIN');
      }

      const approvalMode: 'direct' | 'solo_admin' | 'maker_checker' =
        !fromFund.isRestricted ? 'direct' : adminCount === 1 ? 'solo_admin' : 'maker_checker';

      if (approvalMode === 'maker_checker') {
        if (t.requestedBy === ctx.user.id) throw new LedgerError('MAKER_CHECKER_REQUIRED');
        const [request] = await w.listAudit({ action: 'transfer.request', entityId: t.id, actor: ctx.actor.id });
        if (request) throw new LedgerError('MAKER_CHECKER_REQUIRED');
      }

      if (fromFund.isRestricted && trimText(t.tamleekNote ?? '').length < 10) {
        throw new LedgerError('TAMLEEK_REQUIRED');
      }

      const entryDate = todayDhaka(now);
      const [locked] = await w.select(tables.periodLocks, eq(tables.periodLocks.period, entryDate.slice(0, 7)));
      if (locked) throw new LedgerError('PERIOD_LOCKED');

      const postedEntry = await postTransferJournalEntry(w, ctx, {
        entryDate,
        amount: t.amount,
        reason: t.reason,
        fromFund,
        toFund,
        fromAccount,
        toAccount,
        idempotencyKey: `ift:${t.id}`,
        now,
      });

      const updated = await w.update(tables.interfundTransfers, t.id, {
        status: 'posted',
        approvalMode,
        approvedBy: ctx.user.id,
        adminCountAtApproval: adminCount,
        entryId: postedEntry.id,
        decidedAt: now,
        decisionNote: input.decisionNote,
      });
      if (!updated) throw new LedgerError('NOT_FOUND');

      await audit(w, ctx, {
        action: 'transfer.approve',
        entityType: 'interfund_transfer',
        entityId: updated.id,
        before: { status: t.status },
        after: {
          status: updated.status,
          approvalMode,
          approvedBy: ctx.user.id,
          adminCountAtApproval: adminCount,
          entryId: postedEntry.id,
          entryDate,
          decisionNote: input.decisionNote,
        },
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });

      return { transfer: updated, entry: postedEntry, approvalMode };
    });

    return { ok: true, data };
  } catch (err) {
    return mapLedgerError(err);
  }
}

/**
 * Rejects a `pending_approval` inter-fund transfer with a mandatory `decisionNote` (>= 5 trimmed chars).
 */
export async function rejectPendingTransfer(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta: TransferMetaOpts = {},
): Promise<ActionResult<RejectTransferResultData>> {
  const parsed = rejectTransferSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: zodFieldErrors(parsed.error) };
  }
  const input = parsed.data;
  const now = meta.now ?? new Date();

  try {
    requireCan(ctx, 'transfer.manage', {}, now);
    assertWritable(ctx);

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    const data = await tdb.write(async (w): Promise<RejectTransferResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const existing = await w.require(tables.interfundTransfers, input.transferId);
      if (existing.status !== 'pending_approval') {
        throw new LedgerError('TRANSFER_STATE');
      }

      const updated = await w.update(tables.interfundTransfers, existing.id, {
        status: 'rejected',
        approvedBy: ctx.user.id,
        decidedAt: now,
        decisionNote: input.decisionNote,
      });
      if (!updated) throw new LedgerError('NOT_FOUND');

      await audit(w, ctx, {
        action: 'transfer.reject',
        entityType: 'interfund_transfer',
        entityId: updated.id,
        before: { status: existing.status },
        after: {
          status: updated.status,
          approvedBy: ctx.user.id,
          decisionNote: updated.decisionNote,
        },
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      });

      return {
        transferId: updated.id,
        status: 'rejected',
        decisionNote: updated.decisionNote ?? input.decisionNote,
      };
    });

    return { ok: true, data };
  } catch (err) {
    return mapLedgerError(err);
  }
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
  meta: TransferMetaOpts = {},
): Promise<ActionResult<CancelTransferResultData>> {
  try {
    requireCan(ctx, 'transfer.manage');
    assertWritable(ctx);
    const id = trimText(transferId);
    if (!id) throw new LedgerError('INVALID_INPUT');

    const cleanNote = note ? trimText(note).slice(0, 300) || null : null;
    const now = meta.now ?? new Date();
    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    const cancelled = await tdb.write(async (w) => {
      const existing = await w.require(tables.interfundTransfers, id);
      if (existing.status !== 'pending_approval') {
        throw new LedgerError('TRANSFER_STATE');
      }
      const updated = await w.update(tables.interfundTransfers, existing.id, {
        status: 'cancelled',
        decidedAt: now,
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

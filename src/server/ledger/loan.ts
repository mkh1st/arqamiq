import { randomBytes } from 'node:crypto';
import { and, eq, inArray, isNotNull, type InferSelectModel } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps, type TenantMeta, type TenantWriter } from '@/db/repo';
import { fiscalYear, todayDhaka } from '@/lib/date';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, can, requireCan } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from './errors';
import {
  accountKey,
  DEFAULT_BACKDATE_DAYS,
  formatReceiptNo,
  liquidAccountType,
  type JournalEntryRow,
  type LedgerDeps,
  type PostEntryOpts,
  type ReceiptRow,
  attachmentFingerprint,
  insertEntryAttachments,
  verifyEntryUploads,
} from './post';
import {
  collectLoanSchema,
  giveLoanSchema,
  receiveLoanSchema,
  repayLoanSchema,
  type GiveLoanInput,
  type ReceiveLoanInput,
} from './schemas';

export { collectLoanSchema, giveLoanSchema, receiveLoanSchema, repayLoanSchema };

const MS_PER_DAY = 86_400_000;
const CHUNK_SIZE = 500;
const LIQUID_TYPES = new Set(['asset_cash', 'asset_bank', 'asset_mobile']);

export type LoanRow = InferSelectModel<typeof tables.loans>;
export type LoanPaymentRow = InferSelectModel<typeof tables.loanPayments>;
export type PartyRow = InferSelectModel<typeof tables.parties>;
export type FundRow = InferSelectModel<typeof tables.funds>;
export type PaymentMethodRow = InferSelectModel<typeof tables.paymentMethods>;
export type LedgerAccountRow = InferSelectModel<typeof tables.ledgerAccounts>;

export interface OpenLoanResultData {
  loan: LoanRow;
  entry: JournalEntryRow;
  receipt: ReceiptRow | null;
  replay: boolean;
}

export interface SettleLoanPaymentResultData {
  loan: LoanRow;
  entry: JournalEntryRow;
  payment: LoanPaymentRow;
  receipt: ReceiptRow | null;
  replay: boolean;
}

export interface LoanFundOptionDto {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isDefault: boolean;
  allowOverdraft: boolean;
}

export interface LoanPaymentMethodOptionDto {
  id: string;
  type: 'cash' | 'bank' | 'bkash' | 'nagad' | 'bangla_qr';
  label: string;
}

export interface LoanPartyOptionDto {
  id: string;
  type: 'person' | 'bank' | 'org';
  name: string;
  nameBn: string | null;
  mobile: string | null;
  isActive: boolean;
}

export interface LoanAccountBalanceDto {
  fundId: string;
  paymentMethodId: string | null;
  type: 'asset_cash' | 'asset_bank' | 'asset_mobile';
  balance: number;
}

export interface PartyLoanSummaryDto {
  partyId: string;
  partyType: 'person' | 'bank' | 'org';
  partyName: string;
  partyNameBn: string | null;
  partyMobile: string | null;
  borrowPrincipal: number;
  borrowRepaid: number;
  borrowOutstanding: number;
  lendPrincipal: number;
  lendCollected: number;
  lendOutstanding: number;
  openBorrowCount: number;
  openLendCount: number;
}

export interface LoanItemDto {
  id: string;
  direction: 'borrow' | 'lend';
  partyId: string;
  partyType: 'person' | 'bank' | 'org';
  partyName: string;
  partyNameBn: string | null;
  fundId: string;
  fundCode: string;
  fundName: string;
  fundNameBn: string | null;
  principal: number;
  repaidAmount: number;
  remainingAmount: number;
  openedOn: string;
  dueOn: string | null;
  isOverdue: boolean;
  status: 'open' | 'settled';
  isReversed: boolean;
  note: string | null;
  openEntryId: string;
  openReceiptId: string | null;
  openReceiptNo: string | null;
  openReceiptVoided: boolean;
  paymentCount: number;
  createdAtIso: string;
}

export interface LoansWorkspaceDto {
  writable: boolean;
  today: string;
  minDate: string;
  funds: LoanFundOptionDto[];
  paymentMethods: LoanPaymentMethodOptionDto[];
  accountBalances: LoanAccountBalanceDto[];
  parties: LoanPartyOptionDto[];
  partySummaries: PartyLoanSummaryDto[];
  loans: LoanItemDto[];
  summary: {
    totalBorrowedOpen: number;
    totalLentOpen: number;
    overdueCount: number;
  };
}

export interface LoanTimelinePaymentDto {
  paymentId: string;
  entryId: string;
  entryType: 'loan_repay' | 'loan_collect' | 'reversal';
  entryDate: string;
  amount: number;
  paymentMethodLabel: string | null;
  memo: string | null;
  actorName: string;
  receiptId: string | null;
  receiptNo: string | null;
  receiptVoided: boolean;
  isReversed: boolean;
  reversesEntryId: string | null;
  reversalReason: string | null;
  canReverse: boolean;
  createdAtIso: string;
}

export interface LoanDetailDto {
  writable: boolean;
  today: string;
  minDate: string;
  loan: LoanItemDto;
  partySummary: PartyLoanSummaryDto;
  openPaymentMethodLabel: string | null;
  openActorName: string;
  canReverseOpen: boolean;
  payments: LoanTimelinePaymentDto[];
  paymentMethods: LoanPaymentMethodOptionDto[];
  accountBalances: LoanAccountBalanceDto[];
}

export interface DueLoanItemDto {
  id: string;
  direction: 'borrow' | 'lend';
  partyId: string;
  partyName: string;
  partyNameBn: string | null;
  fundName: string;
  fundNameBn: string | null;
  dueOn: string;
  isOverdue: boolean;
  isDueToday: boolean;
  remainingAmount: number;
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

function validateBusinessDate(today: string, entryDate: string, tenantMeta: TenantMeta): void {
  const diffDays = (parseUtcDayMs(today) - parseUtcDayMs(entryDate)) / MS_PER_DAY;
  if (diffDays < 0) throw new LedgerError('FUTURE_DATE');
  const backdateDays = readIntSetting(tenantMeta.settings, 'backdateDays', DEFAULT_BACKDATE_DAYS);
  if (diffDays > backdateDays) throw new LedgerError('BACKDATE_EXCEEDED');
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
    partyId: null,
    key: accountKey(fund.id, liqType, null, liqPmId, null),
    name: liqType === 'asset_cash' ? `${fund.code} Cash` : `${fund.code} ${pm.label}`,
  });
}

async function ensurePartyLoanAccount(
  w: TenantWriter,
  fund: Pick<FundRow, 'id' | 'code'>,
  party: Pick<PartyRow, 'id' | 'name'>,
  direction: 'borrow' | 'lend',
): Promise<LedgerAccountRow> {
  const type = direction === 'borrow' ? 'liability_loan' : 'asset_receivable';
  return w.ensureLedgerAccount({
    fundId: fund.id,
    type,
    headId: null,
    paymentMethodId: null,
    partyId: party.id,
    key: accountKey(fund.id, type, null, null, party.id),
    name: direction === 'borrow' ? `${fund.code} Loan Payable: ${party.name}` : `${fund.code} Loan Receivable: ${party.name}`,
  });
}

async function issueReceipt(
  w: TenantWriter,
  receiptPrefix: string,
  fy: number,
  entryId: string,
  now: Date,
): Promise<ReceiptRow> {
  const seq = await w.nextReceiptSeq();
  const receiptNo = formatReceiptNo(receiptPrefix, seq);
  const shareToken = randomBytes(24).toString('base64url');
  return w.insert(tables.receipts, {
    id: ulid(),
    entryId,
    year: fy,
    seq,
    receiptNo,
    donorId: null,
    shareToken,
    pdfKey: null,
    voidedByEntryId: null,
    issuedAt: now,
  });
}

async function fetchReversalsForEntries(
  tdb: ReturnType<typeof createTenantDb>,
  entryIds: readonly string[],
): Promise<JournalEntryRow[]> {
  if (entryIds.length === 0) return [];
  const out: JournalEntryRow[] = [];
  for (let i = 0; i < entryIds.length; i += CHUNK_SIZE) {
    const chunk = entryIds.slice(i, i + CHUNK_SIZE);
    const rows = await tdb.select(tables.journalEntries, inArray(tables.journalEntries.reversesEntryId, chunk));
    out.push(...rows);
  }
  return out;
}

async function fetchReceiptsForEntries(
  tdb: ReturnType<typeof createTenantDb>,
  entryIds: readonly string[],
): Promise<ReceiptRow[]> {
  if (entryIds.length === 0) return [];
  const out: ReceiptRow[] = [];
  for (let i = 0; i < entryIds.length; i += CHUNK_SIZE) {
    const chunk = entryIds.slice(i, i + CHUNK_SIZE);
    const rows = await tdb.select(tables.receipts, inArray(tables.receipts.entryId, chunk));
    out.push(...rows);
  }
  return out;
}

function sameOpenPayload(
  existingEntry: JournalEntryRow,
  existingLoan: LoanRow,
  expectedType: 'loan_receive' | 'loan_give',
  direction: 'borrow' | 'lend',
  input: ReceiveLoanInput | GiveLoanInput,
): boolean {
  if (existingEntry.type !== expectedType) return false;
  if (existingLoan.direction !== direction) return false;
  if (existingLoan.partyId !== input.partyId) return false;
  if (existingLoan.dueOn !== (input.dueOn ?? null)) return false;
  if (existingEntry.fundId !== input.fundId) return false;
  if (existingEntry.paymentMethodId !== input.paymentMethodId) return false;
  if (existingEntry.amount !== input.principal || existingEntry.isInKind !== false) return false;
  if (existingEntry.memo !== (input.note ?? null)) return false;
  if (input.entryDate !== undefined && existingEntry.entryDate !== input.entryDate) return false;
  return true;
}

async function openLoan(
  direction: 'borrow' | 'lend',
  ctx: Ctx,
  deps: LedgerDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<OpenLoanResultData>> {
  const schema = direction === 'borrow' ? receiveLoanSchema : giveLoanSchema;
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();
  const entryType = direction === 'borrow' ? 'loan_receive' : 'loan_give';
  const auditAction = direction === 'borrow' ? 'loan.receive' : 'loan.give';

  try {
    assertWritable(ctx);
    requireCan(ctx, 'entry.expense');

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });
    const uploadsVerified = await verifyEntryUploads(tdb, ctx, input);
    const result = await tdb.write(async (w): Promise<OpenLoanResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      // Idempotency lookup before state/date validation so replays always resolve deterministically
      const [existingEntry] = await w.select(
        tables.journalEntries,
        eq(tables.journalEntries.idempotencyKey, input.idempotencyKey),
      );
      if (existingEntry) {
        if (
          existingEntry.createdBy !== ctx.user.id ||
          existingEntry.actorUserId !== ctx.actor.id ||
          existingEntry.status !== 'posted'
        ) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        const [existingLoan] = await w.select(tables.loans, eq(tables.loans.openEntryId, existingEntry.id));
        if (!existingLoan || !sameOpenPayload(existingEntry, existingLoan, entryType, direction, input)) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        const storedAttachments = await w.select(tables.attachments, and(
          eq(tables.attachments.entityType, 'journal_entry'),
          eq(tables.attachments.entityId, existingEntry.id),
        ));
        if (JSON.stringify(attachmentFingerprint(storedAttachments)) !== JSON.stringify(attachmentFingerprint(input.attachments))) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        const [receipt] = await w.select(tables.receipts, eq(tables.receipts.entryId, existingEntry.id));
        return { loan: existingLoan, entry: existingEntry, receipt: receipt ?? null, replay: true };
      }

      const today = todayDhaka(now);
      const entryDate = input.entryDate ?? today;
      const fy = fiscalYear(entryDate);
      validateBusinessDate(today, entryDate, tenantMeta);

      const [locked] = await w.select(tables.periodLocks, eq(tables.periodLocks.period, entryDate.slice(0, 7)));
      if (locked) throw new LedgerError('PERIOD_LOCKED');

      const fund = await w.require(tables.funds, input.fundId);
      if (!fund.isActive) throw new LedgerError('FUND_INACTIVE');

      const party = await w.require(tables.parties, input.partyId);
      if (!party.isActive) throw new LedgerError('PARTY_INACTIVE');

      const pm = await w.require(tables.paymentMethods, input.paymentMethodId);
      if (!pm.isActive) throw new LedgerError('PAYMENT_METHOD_INACTIVE');

      const liquidAcc = await ensureLiquidAccount(w, fund, pm);
      const partyAcc = await ensurePartyLoanAccount(w, fund, party, direction);

      const entryId = ulid();
      await w.insert(tables.journalEntries, {
        id: entryId,
        type: entryType,
        status: 'draft',
        entryDate,
        fiscalYear: fy,
        fundId: fund.id,
        headId: null,
        subtypeId: null,
        donorId: null,
        paymentMethodId: pm.id,
        amount: input.principal,
        isInKind: false,
        memo: input.note,
        payerName: party.name,
        reversesEntryId: null,
        reversalReason: null,
        idempotencyKey: input.idempotencyKey,
        createdBy: ctx.user.id,
        actorUserId: ctx.actor.id,
        impersonationSessionId: ctx.impersonation?.id ?? null,
        postedAt: null,
        createdAt: now,
      });

      const drAcc = direction === 'borrow' ? liquidAcc : partyAcc;
      const crAcc = direction === 'borrow' ? partyAcc : liquidAcc;
      await w.insert(tables.journalLines, {
        id: ulid(),
        entryId,
        lineNo: 1,
        accountId: drAcc.id,
        fundId: drAcc.fundId,
        headId: null,
        debit: input.principal,
        credit: 0,
        memo: null,
      });
      await w.insert(tables.journalLines, {
        id: ulid(),
        entryId,
        lineNo: 2,
        accountId: crAcc.id,
        fundId: crAcc.fundId,
        headId: null,
        debit: 0,
        credit: input.principal,
        memo: null,
      });

      const posted = await w.update(tables.journalEntries, entryId, { status: 'posted', postedAt: now });
      if (input.attachments.length > 0 && !uploadsVerified) throw new LedgerError('INVALID_ATTACHMENT');
      await insertEntryAttachments(w, ctx, entryId, input.attachments, now);
      if (!posted) throw new Error('posted loan entry missing after update');

      const loan = await w.insert(tables.loans, {
        id: ulid(),
        direction,
        partyId: party.id,
        fundId: fund.id,
        principal: input.principal,
        repaidAmount: 0,
        openedOn: entryDate,
        dueOn: input.dueOn,
        status: 'open',
        note: input.note,
        openEntryId: posted.id,
        createdBy: ctx.user.id,
        createdAt: now,
        updatedAt: now,
      });

      const receipt =
        direction === 'borrow' ? await issueReceipt(w, tenantMeta.receiptPrefix, fy, posted.id, now) : null;

      await audit(w, ctx, {
        action: auditAction,
        entityType: 'loan',
        entityId: loan.id,
        before: null,
        after: {
          direction,
          partyId: party.id,
          fundId: fund.id,
          paymentMethodId: pm.id,
          principal: loan.principal,
          openedOn: loan.openedOn,
          dueOn: loan.dueOn,
          entryId: posted.id,
          receiptNo: receipt?.receiptNo ?? null,
          idempotencyKey: posted.idempotencyKey,
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return { loan, entry: posted, receipt, replay: false };
    });

    return { ok: true, data: result };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: auditAction,
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

async function settleLoanPayment(
  direction: 'borrow' | 'lend',
  ctx: Ctx,
  deps: LedgerDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<SettleLoanPaymentResultData>> {
  const schema = direction === 'borrow' ? repayLoanSchema : collectLoanSchema;
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();
  const entryType = direction === 'borrow' ? 'loan_repay' : 'loan_collect';
  const auditAction = direction === 'borrow' ? 'loan.repay' : 'loan.collect';

  try {
    assertWritable(ctx);
    requireCan(ctx, 'entry.expense');

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });
    const uploadsVerified = await verifyEntryUploads(tdb, ctx, input);
    const result = await tdb.write(async (w): Promise<SettleLoanPaymentResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const [existingEntry] = await w.select(
        tables.journalEntries,
        eq(tables.journalEntries.idempotencyKey, input.idempotencyKey),
      );
      if (existingEntry) {
        if (
          existingEntry.createdBy !== ctx.user.id ||
          existingEntry.actorUserId !== ctx.actor.id ||
          existingEntry.status !== 'posted' ||
          existingEntry.type !== entryType
        ) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        const [existingLp] = await w.select(
          tables.loanPayments,
          eq(tables.loanPayments.entryId, existingEntry.id),
        );
        if (
          !existingLp ||
          existingLp.loanId !== input.loanId ||
          existingEntry.paymentMethodId !== input.paymentMethodId ||
          existingEntry.amount !== input.amount ||
          existingEntry.memo !== (input.memo ?? null) ||
          (input.entryDate !== undefined && existingEntry.entryDate !== input.entryDate)
        ) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        const existingLoan = await w.require(tables.loans, existingLp.loanId);
        const storedAttachments = await w.select(tables.attachments, and(
          eq(tables.attachments.entityType, 'journal_entry'),
          eq(tables.attachments.entityId, existingEntry.id),
        ));
        if (JSON.stringify(attachmentFingerprint(storedAttachments)) !== JSON.stringify(attachmentFingerprint(input.attachments))) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        const [receipt] = await w.select(tables.receipts, eq(tables.receipts.entryId, existingEntry.id));
        return {
          loan: existingLoan,
          entry: existingEntry,
          payment: existingLp,
          receipt: receipt ?? null,
          replay: true,
        };
      }

      const today = todayDhaka(now);
      const entryDate = input.entryDate ?? today;
      const fy = fiscalYear(entryDate);
      validateBusinessDate(today, entryDate, tenantMeta);

      const [locked] = await w.select(tables.periodLocks, eq(tables.periodLocks.period, entryDate.slice(0, 7)));
      if (locked) throw new LedgerError('PERIOD_LOCKED');

      const loan = await w.require(tables.loans, input.loanId);
      if (loan.direction !== direction) throw new LedgerError('LOAN_DIRECTION_MISMATCH');

      const [openReversal] = await w.select(
        tables.journalEntries,
        eq(tables.journalEntries.reversesEntryId, loan.openEntryId),
      );
      if (openReversal) throw new LedgerError('LOAN_VOIDED');

      const remaining = loan.principal - loan.repaidAmount;
      if (input.amount > remaining) {
        throw new LedgerError(direction === 'borrow' ? 'LOAN_OVERREPAID' : 'LOAN_OVERCOLLECTED');
      }

      const fund = await w.require(tables.funds, loan.fundId);
      if (!fund.isActive) throw new LedgerError('FUND_INACTIVE');

      const party = await w.require(tables.parties, loan.partyId);
      if (!party.isActive) throw new LedgerError('PARTY_INACTIVE');

      const pm = await w.require(tables.paymentMethods, input.paymentMethodId);
      if (!pm.isActive) throw new LedgerError('PAYMENT_METHOD_INACTIVE');

      const liquidAcc = await ensureLiquidAccount(w, fund, pm);
      const partyAcc = await ensurePartyLoanAccount(w, fund, party, direction);

      const entryId = ulid();
      await w.insert(tables.journalEntries, {
        id: entryId,
        type: entryType,
        status: 'draft',
        entryDate,
        fiscalYear: fy,
        fundId: fund.id,
        headId: null,
        subtypeId: null,
        donorId: null,
        paymentMethodId: pm.id,
        amount: input.amount,
        isInKind: false,
        memo: input.memo,
        payerName: party.name,
        reversesEntryId: null,
        reversalReason: null,
        idempotencyKey: input.idempotencyKey,
        createdBy: ctx.user.id,
        actorUserId: ctx.actor.id,
        impersonationSessionId: ctx.impersonation?.id ?? null,
        postedAt: null,
        createdAt: now,
      });

      // borrow repay: Dr liability_loan / Cr liquid; lend collect: Dr liquid / Cr asset_receivable
      const drAcc = direction === 'borrow' ? partyAcc : liquidAcc;
      const crAcc = direction === 'borrow' ? liquidAcc : partyAcc;
      await w.insert(tables.journalLines, {
        id: ulid(),
        entryId,
        lineNo: 1,
        accountId: drAcc.id,
        fundId: drAcc.fundId,
        headId: null,
        debit: input.amount,
        credit: 0,
        memo: null,
      });
      await w.insert(tables.journalLines, {
        id: ulid(),
        entryId,
        lineNo: 2,
        accountId: crAcc.id,
        fundId: crAcc.fundId,
        headId: null,
        debit: 0,
        credit: input.amount,
        memo: null,
      });

      const posted = await w.update(tables.journalEntries, entryId, { status: 'posted', postedAt: now });
      if (input.attachments.length > 0 && !uploadsVerified) throw new LedgerError('INVALID_ATTACHMENT');
      await insertEntryAttachments(w, ctx, entryId, input.attachments, now);
      if (!posted) throw new Error('posted loan payment entry missing after update');

      const payment = await w.insert(tables.loanPayments, {
        id: ulid(),
        loanId: loan.id,
        entryId: posted.id,
        amount: input.amount,
        createdAt: now,
      });

      const nextRepaid = loan.repaidAmount + input.amount;
      const nextStatus: 'open' | 'settled' = nextRepaid >= loan.principal ? 'settled' : 'open';
      const updatedLoan = await w.update(tables.loans, loan.id, {
        repaidAmount: nextRepaid,
        status: nextStatus,
        updatedAt: now,
      });
      if (!updatedLoan) throw new Error('loan missing after update');

      const receipt =
        direction === 'lend' ? await issueReceipt(w, tenantMeta.receiptPrefix, fy, posted.id, now) : null;

      await audit(w, ctx, {
        action: auditAction,
        entityType: 'loan',
        entityId: loan.id,
        before: {
          repaidAmount: loan.repaidAmount,
          status: loan.status,
        },
        after: {
          repaidAmount: updatedLoan.repaidAmount,
          status: updatedLoan.status,
          amount: input.amount,
          paymentId: payment.id,
          entryId: posted.id,
          paymentMethodId: pm.id,
          receiptNo: receipt?.receiptNo ?? null,
          idempotencyKey: posted.idempotencyKey,
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return { loan: updatedLoan, entry: posted, payment, receipt, replay: false };
    });

    return { ok: true, data: result };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: auditAction,
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/** Borrow money from a party (`Dr asset_cash|bank|mobile / Cr liability_loan:<party>`). Issues a receipt. */
export async function receiveLoan(
  ctx: Ctx,
  deps: LedgerDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<OpenLoanResultData>> {
  return openLoan('borrow', ctx, deps, rawInput, opts);
}

/** Repay borrowed principal (`Dr liability_loan:<party> / Cr asset_cash|bank|mobile`). */
export async function repayLoan(
  ctx: Ctx,
  deps: LedgerDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<SettleLoanPaymentResultData>> {
  return settleLoanPayment('borrow', ctx, deps, rawInput, opts);
}

/** Lend money to a party (`Dr asset_receivable:<party> / Cr asset_cash|bank|mobile`). */
export async function giveLoan(
  ctx: Ctx,
  deps: LedgerDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<OpenLoanResultData>> {
  return openLoan('lend', ctx, deps, rawInput, opts);
}

/** Collect lent principal (`Dr asset_cash|bank|mobile / Cr asset_receivable:<party>`). Issues a receipt. */
export async function collectLoan(
  ctx: Ctx,
  deps: LedgerDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<SettleLoanPaymentResultData>> {
  return settleLoanPayment('lend', ctx, deps, rawInput, opts);
}

function buildPartySummaries(
  loans: readonly LoanItemDto[],
  partiesMap: ReadonlyMap<string, PartyRow>,
): Map<string, PartyLoanSummaryDto> {
  const map = new Map<string, PartyLoanSummaryDto>();
  for (const l of loans) {
    if (l.isReversed) continue;
    let s = map.get(l.partyId);
    if (!s) {
      const party = partiesMap.get(l.partyId);
      s = {
        partyId: l.partyId,
        partyType: party?.type ?? l.partyType,
        partyName: party?.name ?? l.partyName,
        partyNameBn: party?.nameBn ?? l.partyNameBn,
        partyMobile: party?.mobile ?? null,
        borrowPrincipal: 0,
        borrowRepaid: 0,
        borrowOutstanding: 0,
        lendPrincipal: 0,
        lendCollected: 0,
        lendOutstanding: 0,
        openBorrowCount: 0,
        openLendCount: 0,
      };
      map.set(l.partyId, s);
    }
    if (l.direction === 'borrow') {
      s.borrowPrincipal += l.principal;
      s.borrowRepaid += l.repaidAmount;
      s.borrowOutstanding += l.remainingAmount;
      if (l.status === 'open') s.openBorrowCount += 1;
    } else {
      s.lendPrincipal += l.principal;
      s.lendCollected += l.repaidAmount;
      s.lendOutstanding += l.remainingAmount;
      if (l.status === 'open') s.openLendCount += 1;
    }
  }
  return map;
}

/** Loads the Loans workspace: active funds/parties/payment methods, per-party outstanding summaries, and all loans. */
export async function listLoansWorkspace(
  ctx: Ctx,
  deps: TenantDbDeps,
  now: Date = new Date(),
): Promise<LoansWorkspaceDto> {
  requireCan(ctx, 'entry.expense');
  const tdb = createTenantDb(ctx, deps);
  const today = todayDhaka(now);

  const [meta, rawFunds, rawPms, rawAccounts, rawParties, rawLoans, rawLoanPayments] = await Promise.all([
    tdb.tenantMeta(),
    tdb.select(tables.funds),
    tdb.select(tables.paymentMethods),
    tdb.select(tables.ledgerAccounts),
    tdb.select(tables.parties),
    tdb.select(tables.loans),
    tdb.select(tables.loanPayments),
  ]);

  const backdateDays = readIntSetting(meta.settings, 'backdateDays', DEFAULT_BACKDATE_DAYS);
  const minDate = shiftEntryDate(today, -backdateDays);

  const openEntryIds = Array.from(new Set(rawLoans.map((l) => l.openEntryId)));
  const [openReceipts, openReversals] = await Promise.all([
    fetchReceiptsForEntries(tdb, openEntryIds),
    fetchReversalsForEntries(tdb, openEntryIds),
  ]);

  const fundMap = new Map(rawFunds.map((f) => [f.id, f]));
  const partyMap = new Map(rawParties.map((p) => [p.id, p]));
  const openReceiptMap = new Map(openReceipts.map((r) => [r.entryId, r]));
  const reversedOpenSet = new Set(openReversals.map((r) => r.reversesEntryId).filter((v): v is string => !!v));

  const paymentCountByLoan = new Map<string, number>();
  for (const lp of rawLoanPayments) {
    if (lp.amount > 0) {
      paymentCountByLoan.set(lp.loanId, (paymentCountByLoan.get(lp.loanId) ?? 0) + 1);
    }
  }

  const loans: LoanItemDto[] = rawLoans
    .map((l) => {
      const party = partyMap.get(l.partyId);
      const fund = fundMap.get(l.fundId);
      const rcpt = openReceiptMap.get(l.openEntryId);
      const isReversed = reversedOpenSet.has(l.openEntryId) || (rcpt ? rcpt.voidedByEntryId !== null : false);
      const remainingAmount = l.principal - l.repaidAmount;
      const isOverdue = !isReversed && l.status === 'open' && l.dueOn !== null && l.dueOn < today;
      return {
        id: l.id,
        direction: l.direction,
        partyId: l.partyId,
        partyType: party?.type ?? 'person',
        partyName: party?.name ?? '',
        partyNameBn: party?.nameBn ?? null,
        fundId: l.fundId,
        fundCode: fund?.code ?? '',
        fundName: fund?.name ?? '',
        fundNameBn: fund?.nameBn ?? null,
        principal: l.principal,
        repaidAmount: l.repaidAmount,
        remainingAmount,
        openedOn: l.openedOn,
        dueOn: l.dueOn,
        isOverdue,
        status: l.status,
        isReversed,
        note: l.note,
        openEntryId: l.openEntryId,
        openReceiptId: rcpt?.id ?? null,
        openReceiptNo: rcpt?.receiptNo ?? null,
        openReceiptVoided: rcpt ? rcpt.voidedByEntryId !== null : false,
        paymentCount: paymentCountByLoan.get(l.id) ?? 0,
        createdAtIso: l.createdAt.toISOString(),
      };
    })
    .sort((a, b) => {
      if (a.isReversed !== b.isReversed) return Number(a.isReversed) - Number(b.isReversed);
      if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
      if (a.dueOn !== b.dueOn) {
        if (a.dueOn === null) return 1;
        if (b.dueOn === null) return -1;
        return a.dueOn.localeCompare(b.dueOn);
      }
      return b.openedOn.localeCompare(a.openedOn) || b.createdAtIso.localeCompare(a.createdAtIso);
    });

  const summaryMap = buildPartySummaries(loans, partyMap);
  const partySummaries = Array.from(summaryMap.values()).sort(
    (a, b) =>
      b.borrowOutstanding + b.lendOutstanding - (a.borrowOutstanding + a.lendOutstanding) ||
      a.partyName.localeCompare(b.partyName),
  );

  let totalBorrowedOpen = 0;
  let totalLentOpen = 0;
  let overdueCount = 0;
  for (const l of loans) {
    if (l.isReversed || l.status !== 'open') continue;
    if (l.direction === 'borrow') totalBorrowedOpen += l.remainingAmount;
    else totalLentOpen += l.remainingAmount;
    if (l.isOverdue) overdueCount += 1;
  }

  return {
    writable: ctx.writable,
    today,
    minDate,
    funds: rawFunds
      .filter((f) => f.isActive)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
      .map((f) => ({
        id: f.id,
        code: f.code,
        name: f.name,
        nameBn: f.nameBn,
        isDefault: f.isDefault,
        allowOverdraft: f.allowOverdraft,
      })),
    paymentMethods: rawPms
      .filter((pm) => pm.isActive)
      .map((pm) => ({ id: pm.id, type: pm.type, label: pm.label })),
    accountBalances: rawAccounts
      .filter((a) => LIQUID_TYPES.has(a.type))
      .map((a) => ({
        fundId: a.fundId,
        paymentMethodId: a.paymentMethodId,
        type: a.type as 'asset_cash' | 'asset_bank' | 'asset_mobile',
        balance: a.balance,
      })),
    parties: rawParties
      .filter((p) => p.isActive)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => ({
        id: p.id,
        type: p.type,
        name: p.name,
        nameBn: p.nameBn,
        mobile: p.mobile,
        isActive: p.isActive,
      })),
    partySummaries,
    loans,
    summary: {
      totalBorrowedOpen,
      totalLentOpen,
      overdueCount,
    },
  };
}

/** Loads a single loan detail view with per-party summary, repayment timeline, receipt links, and reversals. */
export async function getLoanDetail(
  ctx: Ctx,
  deps: TenantDbDeps,
  loanId: string,
  now: Date = new Date(),
): Promise<LoanDetailDto | null> {
  requireCan(ctx, 'entry.expense');
  const tdb = createTenantDb(ctx, deps);
  const today = todayDhaka(now);

  const loanRow = await tdb.get(tables.loans, loanId);
  if (!loanRow) return null;

  const [meta, party, fund, rawPms, rawAccounts, partyLoans, rawPayments, members] = await Promise.all([
    tdb.tenantMeta(),
    tdb.require(tables.parties, loanRow.partyId),
    tdb.require(tables.funds, loanRow.fundId),
    tdb.select(tables.paymentMethods),
    tdb.select(tables.ledgerAccounts, eq(tables.ledgerAccounts.fundId, loanRow.fundId)),
    tdb.select(tables.loans, eq(tables.loans.partyId, loanRow.partyId)),
    tdb.select(tables.loanPayments, eq(tables.loanPayments.loanId, loanRow.id)),
    tdb.listTenantMembers(),
  ]);

  const backdateDays = readIntSetting(meta.settings, 'backdateDays', DEFAULT_BACKDATE_DAYS);
  const minDate = shiftEntryDate(today, -backdateDays);

  const allEntryIds = Array.from(
    new Set([
      ...partyLoans.map((l) => l.openEntryId),
      ...rawPayments.map((lp) => lp.entryId),
    ]),
  );

  const [entries, receipts, reversals] = await Promise.all([
    (async () => {
      if (allEntryIds.length === 0) return [];
      const out: JournalEntryRow[] = [];
      for (let i = 0; i < allEntryIds.length; i += CHUNK_SIZE) {
        out.push(
          ...(await tdb.select(tables.journalEntries, inArray(tables.journalEntries.id, allEntryIds.slice(i, i + CHUNK_SIZE)))),
        );
      }
      return out;
    })(),
    fetchReceiptsForEntries(tdb, allEntryIds),
    fetchReversalsForEntries(tdb, allEntryIds),
  ]);

  const entryMap = new Map(entries.map((e) => [e.id, e]));
  const receiptMap = new Map(receipts.map((r) => [r.entryId, r]));
  const reversedSet = new Set(reversals.map((r) => r.reversesEntryId).filter((v): v is string => !!v));
  const pmMap = new Map(rawPms.map((pm) => [pm.id, pm]));
  const userMap = new Map(members.map((m) => [m.userId, m.name]));

  const partyLoanItems: LoanItemDto[] = partyLoans.map((l) => {
    const rcpt = receiptMap.get(l.openEntryId);
    const isReversed = reversedSet.has(l.openEntryId) || (rcpt ? rcpt.voidedByEntryId !== null : false);
    const remainingAmount = l.principal - l.repaidAmount;
    return {
      id: l.id,
      direction: l.direction,
      partyId: l.partyId,
      partyType: party.type,
      partyName: party.name,
      partyNameBn: party.nameBn,
      fundId: l.fundId,
      fundCode: fund.code,
      fundName: fund.name,
      fundNameBn: fund.nameBn,
      principal: l.principal,
      repaidAmount: l.repaidAmount,
      remainingAmount,
      openedOn: l.openedOn,
      dueOn: l.dueOn,
      isOverdue: !isReversed && l.status === 'open' && l.dueOn !== null && l.dueOn < today,
      status: l.status,
      isReversed,
      note: l.note,
      openEntryId: l.openEntryId,
      openReceiptId: rcpt?.id ?? null,
      openReceiptNo: rcpt?.receiptNo ?? null,
      openReceiptVoided: rcpt ? rcpt.voidedByEntryId !== null : false,
      paymentCount: l.id === loanRow.id ? rawPayments.filter((p) => p.amount > 0).length : 0,
      createdAtIso: l.createdAt.toISOString(),
    };
  });

  const loanDto = partyLoanItems.find((l) => l.id === loanRow.id)!;
  const partyMap = new Map([[party.id, party]]);
  const partySummary =
    buildPartySummaries(partyLoanItems, partyMap).get(party.id) ?? {
      partyId: party.id,
      partyType: party.type,
      partyName: party.name,
      partyNameBn: party.nameBn,
      partyMobile: party.mobile,
      borrowPrincipal: 0,
      borrowRepaid: 0,
      borrowOutstanding: 0,
      lendPrincipal: 0,
      lendCollected: 0,
      lendOutstanding: 0,
      openBorrowCount: 0,
      openLendCount: 0,
    };

  const openEntry = entryMap.get(loanRow.openEntryId);
  const openPm = openEntry?.paymentMethodId ? pmMap.get(openEntry.paymentMethodId) : undefined;
  const canReverseOpen =
    ctx.writable &&
    !loanDto.isReversed &&
    loanRow.repaidAmount === 0 &&
    !!openEntry &&
    can(ctx, 'entry.reverse', { createdBy: openEntry.createdBy, postedAt: openEntry.postedAt ?? undefined }, now);

  const payments: LoanTimelinePaymentDto[] = rawPayments
    .map((lp) => {
      const entry = entryMap.get(lp.entryId);
      const pm = entry?.paymentMethodId ? pmMap.get(entry.paymentMethodId) : undefined;
      const rcpt = receiptMap.get(lp.entryId);
      const isReversed = reversedSet.has(lp.entryId) || (rcpt ? rcpt.voidedByEntryId !== null : false);
      const canReverse =
        ctx.writable &&
        lp.amount > 0 &&
        !isReversed &&
        !!entry &&
        can(ctx, 'entry.reverse', { createdBy: entry.createdBy, postedAt: entry.postedAt ?? undefined }, now);

      return {
        paymentId: lp.id,
        entryId: lp.entryId,
        entryType: (entry?.type ?? (lp.amount < 0 ? 'reversal' : loanRow.direction === 'borrow' ? 'loan_repay' : 'loan_collect')) as
          | 'loan_repay'
          | 'loan_collect'
          | 'reversal',
        entryDate: entry?.entryDate ?? today,
        amount: lp.amount,
        paymentMethodLabel: pm?.label ?? null,
        memo: entry?.memo ?? null,
        actorName: entry ? (userMap.get(entry.createdBy) ?? '') : '',
        receiptId: rcpt?.id ?? null,
        receiptNo: rcpt?.receiptNo ?? null,
        receiptVoided: rcpt ? rcpt.voidedByEntryId !== null : false,
        isReversed,
        reversesEntryId: entry?.reversesEntryId ?? null,
        reversalReason: entry?.reversalReason ?? null,
        canReverse,
        createdAtIso: lp.createdAt.toISOString(),
      };
    })
    .sort((a, b) => b.entryDate.localeCompare(a.entryDate) || b.createdAtIso.localeCompare(a.createdAtIso));

  return {
    writable: ctx.writable,
    today,
    minDate,
    loan: loanDto,
    partySummary,
    openPaymentMethodLabel: openPm?.label ?? null,
    openActorName: openEntry ? (userMap.get(openEntry.createdBy) ?? '') : '',
    canReverseOpen,
    payments,
    paymentMethods: rawPms
      .filter((pm) => pm.isActive)
      .map((pm) => ({ id: pm.id, type: pm.type, label: pm.label })),
    accountBalances: rawAccounts
      .filter((a) => LIQUID_TYPES.has(a.type))
      .map((a) => ({
        fundId: a.fundId,
        paymentMethodId: a.paymentMethodId,
        type: a.type as 'asset_cash' | 'asset_bank' | 'asset_mobile',
        balance: a.balance,
      })),
  };
}

/** Loads open non-reversed loans with a `dueOn` date for the dashboard due-date widget. */
export async function getUpcomingDueLoans(
  ctx: Ctx,
  deps: TenantDbDeps,
  now: Date = new Date(),
): Promise<DueLoanItemDto[]> {
  if (!can(ctx, 'entry.expense')) return [];
  const tdb = createTenantDb(ctx, deps);
  const today = todayDhaka(now);

  const openDueLoans = await tdb.select(
    tables.loans,
    and(eq(tables.loans.status, 'open'), isNotNull(tables.loans.dueOn)),
  );
  if (openDueLoans.length === 0) return [];

  const openEntryIds = openDueLoans.map((l) => l.openEntryId);
  const [reversals, rawParties, rawFunds] = await Promise.all([
    fetchReversalsForEntries(tdb, openEntryIds),
    tdb.select(tables.parties),
    tdb.select(tables.funds),
  ]);

  const reversedSet = new Set(reversals.map((r) => r.reversesEntryId).filter((v): v is string => !!v));
  const partyMap = new Map(rawParties.map((p) => [p.id, p]));
  const fundMap = new Map(rawFunds.map((f) => [f.id, f]));

  return openDueLoans
    .filter((l) => !reversedSet.has(l.openEntryId) && l.dueOn !== null)
    .map((l) => {
      const party = partyMap.get(l.partyId);
      const fund = fundMap.get(l.fundId);
      const dueOn = l.dueOn!;
      return {
        id: l.id,
        direction: l.direction,
        partyId: l.partyId,
        partyName: party?.name ?? '',
        partyNameBn: party?.nameBn ?? null,
        fundName: fund?.name ?? '',
        fundNameBn: fund?.nameBn ?? null,
        dueOn,
        isOverdue: dueOn < today,
        isDueToday: dueOn === today,
        remainingAmount: l.principal - l.repaidAmount,
      };
    })
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn) || b.remainingAmount - a.remainingAmount);
}

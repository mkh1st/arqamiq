import { and, eq, gte, inArray, lte, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, listGoodsUnits, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { isEntryDate, todayDhaka, toEntryDate } from '@/lib/date';
import { trimText } from '@/lib/text';
import { can, requireCan } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from '@/server/ledger/errors';
import { getIntlMonthLabels, getPledgeArrears, type MatrixCellStatus, type PledgeFrequency, type PledgeStatus } from '@/server/ledger/pledge';
import {
  getPositionSummaryReport,
  getProfitAndLossReport,
  type PositionFundRowDto,
  type PositionLiquidAccountDto,
  type PositionPartyLoanDto,
  type PositionSummaryReportDto,
  type ProfitAndLossFundRowDto,
  type ProfitAndLossHeadRowDto,
  type ProfitAndLossReportDto,
} from './pnl';

export type {
  PositionFundRowDto,
  PositionLiquidAccountDto,
  PositionPartyLoanDto,
  PositionSummaryReportDto,
  ProfitAndLossFundRowDto,
  ProfitAndLossHeadRowDto,
  ProfitAndLossReportDto,
};

export const REPORT_KINDS = ['fund', 'head', 'cashbook', 'collector', 'pledge', 'goods', 'transfer', 'pnl', 'position'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const RANGE_PRESETS = ['today', 'month', 'year', 'custom'] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];

const LIQUID_TYPES = new Set(['asset_cash', 'asset_bank', 'asset_mobile']);
const CHUNK_SIZE = 500;
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;
export const MAX_REPORT_RANGE_DAYS = 366;

const optionalIdSchema = z
  .string()
  .transform(trimText)
  .transform((v) => (v.length === 0 ? null : v))
  .refine((v) => v === null || v.length <= 64, 'tooLong')
  .nullable()
  .optional()
  .default(null);

const optionalDateSchema = z
  .string()
  .transform(trimText)
  .transform((v) => (v.length === 0 ? null : v))
  .refine((v) => v === null || isEntryDate(v), 'invalid')
  .nullable()
  .optional()
  .default(null);

export const reportsFilterSchema = z.object({
  report: z.enum(REPORT_KINDS).optional(),
  range: z.enum(RANGE_PRESETS).optional().default('month'),
  dateFrom: optionalDateSchema,
  dateTo: optionalDateSchema,
  fundId: optionalIdSchema,
  year: z.number().int().min(MIN_YEAR).max(MAX_YEAR).nullable().optional().default(null),
  hideReversed: z.boolean().optional().default(true),
  locale: z.enum(['bn', 'en']).optional(),
});

export type ReportsFilterInput = z.infer<typeof reportsFilterSchema>;

export interface ReportFundOptionDto {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isRestricted: boolean;
  isActive: boolean;
}

export interface ResolvedReportFilters {
  report: ReportKind;
  range: RangePreset;
  dateFrom: string;
  dateTo: string;
  fundId: string | null;
  year: number;
  hideReversed: boolean;
  locale: 'bn' | 'en';
}

// ─── 1. Fund-wise summary ─────────────────────────────────────
export interface FundSummaryRowDto {
  fundId: string;
  code: string;
  name: string;
  nameBn: string | null;
  isRestricted: boolean;
  isActive: boolean;
  liquid: number;
  inventory: number;
  payable: number;
  receivable: number;
  netBalance: number;
  rangeIncome: number;
  rangeExpense: number;
  transfersIn: number;
  transfersOut: number;
  netRangeChange: number;
}

export interface FundSummaryReportDto {
  funds: FundSummaryRowDto[];
  totals: {
    liquid: number;
    inventory: number;
    payable: number;
    receivable: number;
    netBalance: number;
    rangeIncome: number;
    rangeExpense: number;
    transfersIn: number;
    transfersOut: number;
    netRangeChange: number;
  };
}

// ─── 2. Head-wise summary ─────────────────────────────────────
export interface HeadSubtypeSummaryDto {
  subtypeId: string | null;
  name: string | null;
  nameBn: string | null;
  amount: number;
  entryCount: number;
}

export interface HeadSummaryRowDto {
  headId: string;
  code: string;
  name: string;
  nameBn: string | null;
  kind: 'income' | 'expense';
  isSystem: boolean;
  totalAmount: number;
  entryCount: number;
  subtypes: HeadSubtypeSummaryDto[];
}

export interface HeadSummaryReportDto {
  incomeHeads: HeadSummaryRowDto[];
  expenseHeads: HeadSummaryRowDto[];
  totalIncome: number;
  totalExpense: number;
  netSurplus: number;
  hiddenPairsCount: number;
}

// ─── 3. Daily cash book ───────────────────────────────────────
export type CashBookCategory =
  | 'income'
  | 'expense'
  | 'transfer'
  | 'loan'
  | 'cash_move'
  | 'goods'
  | 'opening'
  | 'reversal';

export interface CashBookEntryDto {
  id: string;
  entryDate: string;
  postedAtIso: string;
  type: string;
  category: CashBookCategory;
  countsInIncomeExpense: boolean;
  amount: number;
  fundId: string | null;
  fundName: string | null;
  fundNameBn: string | null;
  toFundName: string | null;
  toFundNameBn: string | null;
  headName: string | null;
  headNameBn: string | null;
  subtypeName: string | null;
  subtypeNameBn: string | null;
  paymentMethodLabel: string | null;
  donorName: string | null;
  payerName: string | null;
  creatorName: string;
  receiptId: string | null;
  receiptNo: string | null;
  isInKind: boolean;
  isUnvaluedMemo: boolean;
  goodsDescription: string | null;
  goodsQuantityMilli: number | null;
  goodsUnitName: string | null;
  goodsUnitNameBn: string | null;
  isReversed: boolean;
  reversesEntryId: string | null;
  reversalReason: string | null;
  memo: string | null;
}

export interface CashBookReportDto {
  entries: CashBookEntryDto[];
  summary: {
    totalIncome: number;
    totalExpense: number;
    netSurplus: number;
    liquidInflow: number;
    liquidOutflow: number;
    entryCount: number;
    hiddenPairsCount: number;
  };
}

// ─── 4. Collector report ──────────────────────────────────────
export interface CollectorMethodBreakdownDto {
  paymentMethodId: string | null;
  paymentMethodType: string;
  label: string;
  amount: number;
  count: number;
}

export interface CollectorReportRowDto {
  userId: string;
  name: string;
  role: string;
  totalAmount: number;
  cashIncomeAmount: number;
  valuedGoodsAmount: number;
  unvaluedGoodsCount: number;
  entryCount: number;
  byPaymentMethod: CollectorMethodBreakdownDto[];
}

export interface CollectorReportDto {
  collectors: CollectorReportRowDto[];
  totals: {
    totalAmount: number;
    cashIncomeAmount: number;
    valuedGoodsAmount: number;
    unvaluedGoodsCount: number;
    entryCount: number;
    byPaymentMethod: CollectorMethodBreakdownDto[];
  };
  hiddenPairsCount: number;
}

// ─── 5. Pledge matrix ─────────────────────────────────────────
export type ReportPledgeCellStatus = 'paid' | 'partial' | 'unpaid' | 'waived' | 'none';

export interface PledgeReportCellDto {
  period: string;
  dueAmount: number;
  paidAmount: number;
  status: ReportPledgeCellStatus;
}

export interface PledgeReportRowDto {
  pledgeId: string;
  donorId: string;
  donorCode: string;
  donorName: string;
  donorNameBn: string | null;
  fundId: string;
  fundName: string;
  fundNameBn: string | null;
  headName: string;
  headNameBn: string | null;
  subtypeName: string | null;
  subtypeNameBn: string | null;
  frequency: PledgeFrequency;
  amount: number;
  startPeriod: string;
  endPeriod: string | null;
  status: PledgeStatus;
  yearDueAmount: number;
  yearPaidAmount: number;
  yearArrearsAmount: number;
  yearArrearsCount: number;
  cells: PledgeReportCellDto[];
}

export interface PledgeMatrixReportDto {
  year: number;
  monthLabels: { month: string; period: string; shortLabel: string; longLabel: string }[];
  pledges: PledgeReportRowDto[];
  summary: {
    totalPledges: number;
    totalDue: number;
    totalPaid: number;
    totalArrears: number;
    arrearsPeriodsCount: number;
  };
}

// ─── 6. Goods register ────────────────────────────────────────
export interface GoodsReportMovementDto {
  id: string;
  type: 'store' | 'sell' | 'distribute' | 'write_off';
  date: string;
  quantityMilli: number;
  bookValueOut: number;
  proceeds: number;
  note: string | null;
}

export interface GoodsReportItemDto {
  id: string;
  description: string;
  fundId: string;
  fundCode: string;
  fundName: string;
  fundNameBn: string | null;
  headName: string;
  headNameBn: string | null;
  donorName: string | null;
  donorNameBn: string | null;
  payerName: string | null;
  receiptEntryId: string;
  receiptDate: string;
  receiptNo: string | null;
  quantityMilli: number;
  remainingMilli: number;
  unitCode: string;
  unitName: string;
  unitNameBn: string;
  isValued: boolean;
  estimatedValue: number | null;
  remainingBookValue: number;
  status: 'received' | 'stored' | 'partially_disposed' | 'sold' | 'distributed' | 'written_off';
  location: string | null;
  isReversed: boolean;
  movementsInRange: GoodsReportMovementDto[];
}

export interface GoodsRegisterReportDto {
  items: GoodsReportItemDto[];
  summary: {
    totalItemsCount: number;
    valuedItemsCount: number;
    unvaluedMemoCount: number;
    totalEstimatedValue: number;
    totalRemainingBookValue: number;
    totalDisposalsBookValueOut: number;
    totalSaleProceeds: number;
    hiddenPairsCount: number;
  };
}

// ─── 7. Transfer register ─────────────────────────────────────
export interface TransferReportItemDto {
  id: string;
  transferDate: string;
  fromFundId: string;
  fromFundCode: string;
  fromFundName: string;
  fromFundNameBn: string | null;
  fromFundRestricted: boolean;
  toFundId: string;
  toFundCode: string;
  toFundName: string;
  toFundNameBn: string | null;
  fromAccountLabel: string;
  toAccountLabel: string;
  amount: number;
  status: 'pending_approval' | 'posted' | 'rejected' | 'cancelled';
  approvalMode: 'direct' | 'maker_checker' | 'solo_admin' | null;
  hasTamleekNote: boolean;
  tamleekNote: string | null;
  hasTamleekAttachment: boolean;
  reason: string;
  requesterName: string;
  approverName: string | null;
  decisionNote: string | null;
}

export interface TransferRegisterReportDto {
  transfers: TransferReportItemDto[];
  summary: {
    totalCount: number;
    postedCount: number;
    pendingCount: number;
    rejectedCount: number;
    cancelledCount: number;
    postedAmount: number;
    pendingAmount: number;
  };
}

export type ReportPayload =
  | { kind: 'fund'; data: FundSummaryReportDto }
  | { kind: 'head'; data: HeadSummaryReportDto }
  | { kind: 'cashbook'; data: CashBookReportDto }
  | { kind: 'collector'; data: CollectorReportDto }
  | { kind: 'pledge'; data: PledgeMatrixReportDto }
  | { kind: 'goods'; data: GoodsRegisterReportDto }
  | { kind: 'transfer'; data: TransferRegisterReportDto }
  | { kind: 'pnl'; data: ProfitAndLossReportDto }
  | { kind: 'position'; data: PositionSummaryReportDto };

export interface ReportsWorkspaceDto {
  isCollectorScoped: boolean;
  allowedReports: readonly ReportKind[];
  today: string;
  currentYear: number;
  funds: ReportFundOptionDto[];
  filters: ResolvedReportFilters;
  payload: ReportPayload;
}

/**
 * Resolves a preset or custom Asia/Dhaka date range into `[dateFrom, dateTo]` (`YYYY-MM-DD`).
 */
export function resolveDateRange(
  range: RangePreset,
  customFrom: string | null,
  customTo: string | null,
  now: Date = new Date(),
): { ok: true; dateFrom: string; dateTo: string; today: string } | { ok: false; fieldErrors: Record<string, string[]> } {
  const today = todayDhaka(now);
  const hasExplicitBounds = customFrom !== null || customTo !== null;
  if (!hasExplicitBounds && range === 'today') {
    return { ok: true, dateFrom: today, dateTo: today, today };
  }
  if (!hasExplicitBounds && range === 'month') {
    const yStr = today.slice(0, 4);
    const mStr = today.slice(5, 7);
    const lastDay = String(new Date(Date.UTC(Number(yStr), Number(mStr), 0)).getUTCDate()).padStart(2, '0');
    return { ok: true, dateFrom: `${yStr}-${mStr}-01`, dateTo: `${yStr}-${mStr}-${lastDay}`, today };
  }
  if (!hasExplicitBounds && range === 'year') {
    const yStr = today.slice(0, 4);
    return { ok: true, dateFrom: `${yStr}-01-01`, dateTo: `${yStr}-12-31`, today };
  }

  const fieldErrors: Record<string, string[]> = {};
  if (!customFrom || !isEntryDate(customFrom)) fieldErrors.dateFrom = ['required'];
  if (!customTo || !isEntryDate(customTo)) fieldErrors.dateTo = ['required'];
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }
  if (customFrom! > customTo!) {
    return { ok: false, fieldErrors: { dateTo: ['dateOrder'] } };
  }
  const fromMs = Date.parse(`${customFrom!}T00:00:00Z`);
  const toMs = Date.parse(`${customTo!}T00:00:00Z`);
  const spanDays = Math.floor((toMs - fromMs) / 86_400_000) + 1;
  if (spanDays > MAX_REPORT_RANGE_DAYS) {
    return { ok: false, fieldErrors: { dateTo: ['rangeTooLong'] } };
  }
  return { ok: true, dateFrom: customFrom!, dateTo: customTo!, today };
}

function findReversedPairsInSet(
  entries: readonly { id: string; type: string; reversesEntryId: string | null }[],
): { hiddenPairIds: Set<string>; reversedTargetIds: Set<string>; hiddenPairsCount: number } {
  const entryIds = new Set(entries.map((e) => e.id));
  const hiddenPairIds = new Set<string>();
  const reversedTargetIds = new Set<string>();
  let hiddenPairsCount = 0;

  for (const e of entries) {
    if (e.type === 'reversal' && e.reversesEntryId) {
      reversedTargetIds.add(e.reversesEntryId);
      if (entryIds.has(e.reversesEntryId)) {
        hiddenPairIds.add(e.id);
        hiddenPairIds.add(e.reversesEntryId);
        hiddenPairsCount++;
      }
    }
  }
  return { hiddenPairIds, reversedTargetIds, hiddenPairsCount };
}

async function selectInChunks<T extends Parameters<ReturnType<typeof createTenantDb>['select']>[0]>(
  tdb: ReturnType<typeof createTenantDb>,
  table: T,
  col: Parameters<typeof inArray>[0],
  ids: readonly string[],
): Promise<T['$inferSelect'][]> {
  if (ids.length === 0) return [];
  const all: T['$inferSelect'][] = [];
  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    const chunk = ids.slice(i, i + CHUNK_SIZE);
    const rows = await tdb.select(table, inArray(col, chunk));
    all.push(...rows);
  }
  return all;
}

async function loadLinesForEntries(
  tdb: ReturnType<typeof createTenantDb>,
  entryIds: readonly string[],
): Promise<(typeof tables.journalLines.$inferSelect)[]> {
  return selectInChunks(tdb, tables.journalLines, tables.journalLines.entryId, entryIds);
}

function mapMatrixStatus(status: MatrixCellStatus): ReportPledgeCellStatus {
  return status === 'not_yet' ? 'none' : status;
}

function classifyCashBookCategory(type: string): CashBookCategory {
  if (type === 'income') return 'income';
  if (type === 'expense') return 'expense';
  if (type === 'transfer') return 'transfer';
  if (type === 'cash_move') return 'cash_move';
  if (type === 'opening_balance') return 'opening';
  if (type === 'reversal') return 'reversal';
  if (type.startsWith('loan_')) return 'loan';
  if (type.startsWith('goods_')) return 'goods';
  return 'income';
}

/**
 * Loads one of the 7 financial/operational reports strictly scoped to `ctx.tenant.id` via `createTenantDb`,
 * enforcing `report.own` (collector: `collector` & `cashbook` only, SQL-filtered to own entries) and
 * `report.all` (admin/cashier: all 7 reports).
 */
export async function loadReportsWorkspace(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown = {},
  now: Date = new Date(),
  options: { pledgeAsOf?: string } = {},
): Promise<ActionResult<ReportsWorkspaceDto>> {
  const parsed = reportsFilterSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;

  try {
    requireCan(ctx, 'report.own', {}, now);
    const isCollectorScoped = !can(ctx, 'report.all', {}, now);
    const allowedReports: readonly ReportKind[] = isCollectorScoped
      ? ['collector', 'cashbook']
      : REPORT_KINDS;

    const report: ReportKind = input.report ?? (isCollectorScoped ? 'collector' : 'fund');
    if (isCollectorScoped && report !== 'collector' && report !== 'cashbook') {
      throw new LedgerError('FORBIDDEN');
    }

    const resolvedRange = resolveDateRange(input.range, input.dateFrom, input.dateTo, now);
    if (!resolvedRange.ok) {
      return { ok: false, code: 'INVALID_INPUT', fieldErrors: resolvedRange.fieldErrors };
    }

    const { pledgeAsOf } = options;
    if (pledgeAsOf !== undefined && (
      report !== 'pledge' || !isEntryDate(pledgeAsOf) || pledgeAsOf > resolvedRange.today
    )) {
      return { ok: false, code: 'INVALID_INPUT', fieldErrors: { pledgeAsOf: ['invalid'] } };
    }
    const reportToday = pledgeAsOf ?? resolvedRange.today;

    const tdb = createTenantDb(ctx, deps);
    if (input.fundId) {
      await tdb.require(tables.funds, input.fundId);
    }

    const currentYear = Number(reportToday.slice(0, 4));
    const year = input.year ?? currentYear;
    const locale = input.locale ?? ctx.tenant.defaultLocale;

    const rawFunds = await tdb.select(tables.funds);
    const funds: ReportFundOptionDto[] = [...rawFunds]
      .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
      .map((f) => ({
        id: f.id,
        code: f.code,
        name: f.name,
        nameBn: f.nameBn,
        isRestricted: f.isRestricted,
        isActive: f.isActive,
      }));

    const filters: ResolvedReportFilters = {
      report,
      range: input.range,
      dateFrom: resolvedRange.dateFrom,
      dateTo: resolvedRange.dateTo,
      fundId: input.fundId,
      year,
      hideReversed: input.hideReversed,
      locale,
    };

    let payload: ReportPayload;
    switch (report) {
      case 'fund':
        payload = { kind: 'fund', data: await buildFundReport(tdb, rawFunds, filters) };
        break;
      case 'head':
        payload = { kind: 'head', data: await buildHeadReport(tdb, filters) };
        break;
      case 'cashbook':
        payload = { kind: 'cashbook', data: await buildCashBookReport(ctx, tdb, deps, rawFunds, filters, isCollectorScoped) };
        break;
      case 'collector':
        payload = { kind: 'collector', data: await buildCollectorReport(ctx, tdb, filters, isCollectorScoped) };
        break;
      case 'pledge':
        payload = { kind: 'pledge', data: await buildPledgeReport(tdb, rawFunds, filters, reportToday) };
        break;
      case 'goods':
        payload = { kind: 'goods', data: await buildGoodsReport(ctx, tdb, deps, rawFunds, filters) };
        break;
      case 'transfer':
        payload = { kind: 'transfer', data: await buildTransferReport(tdb, rawFunds, filters) };
        break;
      case 'pnl':
        payload = {
          kind: 'pnl',
          data: await getProfitAndLossReport(tdb, {
            dateFrom: filters.dateFrom,
            dateTo: filters.dateTo,
            fundId: filters.fundId,
            hideReversed: filters.hideReversed,
          }),
        };
        break;
      case 'position':
        payload = {
          kind: 'position',
          data: await getPositionSummaryReport(tdb, {
            fundId: filters.fundId,
          }),
        };
        break;
    }

    return {
      ok: true,
      data: {
        isCollectorScoped,
        allowedReports,
        today: reportToday,
        currentYear,
        funds,
        filters,
        payload,
      },
    };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'reports.load',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

async function buildFundReport(
  tdb: ReturnType<typeof createTenantDb>,
  rawFunds: (typeof tables.funds.$inferSelect)[],
  filters: ResolvedReportFilters,
): Promise<FundSummaryReportDto> {
  const [rawAccounts, entriesInRange] = await Promise.all([
    tdb.select(tables.ledgerAccounts),
    tdb.select(
      tables.journalEntries,
      and(
        eq(tables.journalEntries.status, 'posted'),
        gte(tables.journalEntries.entryDate, filters.dateFrom),
        lte(tables.journalEntries.entryDate, filters.dateTo),
      ),
    ),
  ]);

  const lines = await loadLinesForEntries(tdb, entriesInRange.map((e) => e.id));
  const accountById = new Map(rawAccounts.map((a) => [a.id, a]));
  const entryById = new Map(entriesInRange.map((e) => [e.id, e]));

  const balMap = new Map<string, { liquid: number; inventory: number; payable: number; receivable: number }>();
  const ensureBal = (fundId: string) => {
    let b = balMap.get(fundId);
    if (!b) {
      b = { liquid: 0, inventory: 0, payable: 0, receivable: 0 };
      balMap.set(fundId, b);
    }
    return b;
  };

  for (const acc of rawAccounts) {
    const b = ensureBal(acc.fundId);
    if (LIQUID_TYPES.has(acc.type)) b.liquid += acc.balance;
    else if (acc.type === 'asset_inventory') b.inventory += acc.balance;
    else if (acc.type === 'liability_loan') b.payable += -acc.balance;
    else if (acc.type === 'asset_receivable') b.receivable += acc.balance;
  }

  const rangeMap = new Map<string, { income: number; expense: number; transfersIn: number; transfersOut: number }>();
  const ensureRange = (fundId: string) => {
    let r = rangeMap.get(fundId);
    if (!r) {
      r = { income: 0, expense: 0, transfersIn: 0, transfersOut: 0 };
      rangeMap.set(fundId, r);
    }
    return r;
  };

  for (const line of lines) {
    const acc = accountById.get(line.accountId);
    const entry = entryById.get(line.entryId);
    if (!acc || !entry) continue;
    const r = ensureRange(line.fundId);
    if (acc.type === 'income') {
      r.income += line.credit - line.debit;
    } else if (acc.type === 'expense') {
      r.expense += line.debit - line.credit;
    } else if (acc.type === 'equity_interfund' && entry.type === 'transfer') {
      r.transfersIn += line.credit;
      r.transfersOut += line.debit;
    }
  }

  const filteredFunds = [...rawFunds]
    .filter((f) => !filters.fundId || f.id === filters.fundId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));

  const totals = {
    liquid: 0,
    inventory: 0,
    payable: 0,
    receivable: 0,
    netBalance: 0,
    rangeIncome: 0,
    rangeExpense: 0,
    transfersIn: 0,
    transfersOut: 0,
    netRangeChange: 0,
  };

  const funds: FundSummaryRowDto[] = filteredFunds.map((f) => {
    const b = balMap.get(f.id) ?? { liquid: 0, inventory: 0, payable: 0, receivable: 0 };
    const r = rangeMap.get(f.id) ?? { income: 0, expense: 0, transfersIn: 0, transfersOut: 0 };
    const netBalance = b.liquid + b.inventory - b.payable + b.receivable;
    const netRangeChange = r.income - r.expense + r.transfersIn - r.transfersOut;

    totals.liquid += b.liquid;
    totals.inventory += b.inventory;
    totals.payable += b.payable;
    totals.receivable += b.receivable;
    totals.netBalance += netBalance;
    totals.rangeIncome += r.income;
    totals.rangeExpense += r.expense;
    totals.transfersIn += r.transfersIn;
    totals.transfersOut += r.transfersOut;
    totals.netRangeChange += netRangeChange;

    return {
      fundId: f.id,
      code: f.code,
      name: f.name,
      nameBn: f.nameBn,
      isRestricted: f.isRestricted,
      isActive: f.isActive,
      liquid: b.liquid,
      inventory: b.inventory,
      payable: b.payable,
      receivable: b.receivable,
      netBalance,
      rangeIncome: r.income,
      rangeExpense: r.expense,
      transfersIn: r.transfersIn,
      transfersOut: r.transfersOut,
      netRangeChange,
    };
  });

  return { funds, totals };
}

async function buildHeadReport(
  tdb: ReturnType<typeof createTenantDb>,
  filters: ResolvedReportFilters,
): Promise<HeadSummaryReportDto> {
  const [rawHeads, rawSubtypes, rawAccounts, entriesInRange] = await Promise.all([
    tdb.select(tables.heads),
    tdb.select(tables.headSubtypes),
    tdb.select(tables.ledgerAccounts),
    tdb.select(
      tables.journalEntries,
      and(
        eq(tables.journalEntries.status, 'posted'),
        gte(tables.journalEntries.entryDate, filters.dateFrom),
        lte(tables.journalEntries.entryDate, filters.dateTo),
      ),
    ),
  ]);

  const lines = await loadLinesForEntries(tdb, entriesInRange.map((e) => e.id));
  const headById = new Map(rawHeads.map((h) => [h.id, h]));
  const subtypeById = new Map(rawSubtypes.map((s) => [s.id, s]));
  const accountById = new Map(rawAccounts.map((a) => [a.id, a]));
  const entryById = new Map(entriesInRange.map((e) => [e.id, e]));

  // Only consider entries that touch income/expense lines (optionally in filters.fundId) for hideReversed pairing
  const relevantEntries: typeof entriesInRange = [];
  const relevantIds = new Set<string>();
  for (const line of lines) {
    if (filters.fundId && line.fundId !== filters.fundId) continue;
    const acc = accountById.get(line.accountId);
    if (!acc || (acc.type !== 'income' && acc.type !== 'expense')) continue;
    if (!relevantIds.has(line.entryId)) {
      relevantIds.add(line.entryId);
      const e = entryById.get(line.entryId);
      if (e) relevantEntries.push(e);
    }
  }
  const { hiddenPairIds, hiddenPairsCount } = findReversedPairsInSet(relevantEntries);

  interface HeadAcc {
    headId: string;
    totalAmount: number;
    visibleEntries: Set<string>;
    subtypes: Map<string, { subtypeId: string | null; amount: number; visibleEntries: Set<string> }>;
  }
  const byHead = new Map<string, HeadAcc>();

  let totalIncome = 0;
  let totalExpense = 0;

  for (const line of lines) {
    if (filters.fundId && line.fundId !== filters.fundId) continue;
    const acc = accountById.get(line.accountId);
    const entry = entryById.get(line.entryId);
    if (!acc || !entry) continue;
    if (acc.type !== 'income' && acc.type !== 'expense') continue;

    const headId = line.headId ?? acc.headId;
    if (!headId) continue;

    const delta = acc.type === 'income' ? line.credit - line.debit : line.debit - line.credit;
    if (acc.type === 'income') totalIncome += delta;
    else totalExpense += delta;

    let hAcc = byHead.get(headId);
    if (!hAcc) {
      hAcc = { headId, totalAmount: 0, visibleEntries: new Set(), subtypes: new Map() };
      byHead.set(headId, hAcc);
    }
    hAcc.totalAmount += delta;

    const isHidden = filters.hideReversed && hiddenPairIds.has(entry.id);
    if (!isHidden) {
      hAcc.visibleEntries.add(entry.id);
    }

    const subKey = entry.subtypeId ?? '__none__';
    let sAcc = hAcc.subtypes.get(subKey);
    if (!sAcc) {
      sAcc = { subtypeId: entry.subtypeId, amount: 0, visibleEntries: new Set() };
      hAcc.subtypes.set(subKey, sAcc);
    }
    sAcc.amount += delta;
    if (!isHidden) {
      sAcc.visibleEntries.add(entry.id);
    }
  }

  const buildRows = (kind: 'income' | 'expense'): HeadSummaryRowDto[] => {
    const out: HeadSummaryRowDto[] = [];
    for (const head of rawHeads) {
      if (head.kind !== kind) continue;
      const acc = byHead.get(head.id);
      if (!acc) continue;
      if (filters.hideReversed && acc.totalAmount === 0 && acc.visibleEntries.size === 0) continue;

      const subtypeRows: HeadSubtypeSummaryDto[] = [];
      const hasNamedSubtypes = Array.from(acc.subtypes.values()).some((s) => s.subtypeId !== null);
      if (hasNamedSubtypes) {
        for (const s of acc.subtypes.values()) {
          if (filters.hideReversed && s.amount === 0 && s.visibleEntries.size === 0) continue;
          const subMeta = s.subtypeId ? subtypeById.get(s.subtypeId) : undefined;
          subtypeRows.push({
            subtypeId: s.subtypeId,
            name: subMeta?.name ?? null,
            nameBn: subMeta?.nameBn ?? null,
            amount: s.amount,
            entryCount: s.visibleEntries.size,
          });
        }
        subtypeRows.sort((a, b) => {
          if (a.subtypeId === null) return 1;
          if (b.subtypeId === null) return -1;
          const sa = subtypeById.get(a.subtypeId)?.sortOrder ?? 0;
          const sb = subtypeById.get(b.subtypeId)?.sortOrder ?? 0;
          return sa - sb || b.amount - a.amount;
        });
      }

      out.push({
        headId: head.id,
        code: head.code,
        name: head.name,
        nameBn: head.nameBn,
        kind: head.kind,
        isSystem: head.isSystem,
        totalAmount: acc.totalAmount,
        entryCount: acc.visibleEntries.size,
        subtypes: subtypeRows,
      });
    }
    out.sort((a, b) => {
      const ha = headById.get(a.headId);
      const hb = headById.get(b.headId);
      return (ha?.sortOrder ?? 0) - (hb?.sortOrder ?? 0) || b.totalAmount - a.totalAmount;
    });
    return out;
  };

  return {
    incomeHeads: buildRows('income'),
    expenseHeads: buildRows('expense'),
    totalIncome,
    totalExpense,
    netSurplus: totalIncome - totalExpense,
    hiddenPairsCount: filters.hideReversed ? hiddenPairsCount : 0,
  };
}

async function buildCashBookReport(
  ctx: Ctx,
  tdb: ReturnType<typeof createTenantDb>,
  deps: TenantDbDeps,
  rawFunds: (typeof tables.funds.$inferSelect)[],
  filters: ResolvedReportFilters,
  isCollectorScoped: boolean,
): Promise<CashBookReportDto> {
  const entryConditions: SQL[] = [
    eq(tables.journalEntries.status, 'posted'),
    gte(tables.journalEntries.entryDate, filters.dateFrom),
    lte(tables.journalEntries.entryDate, filters.dateTo),
  ];
  // Query-level collector RBAC
  if (isCollectorScoped) {
    entryConditions.push(eq(tables.journalEntries.createdBy, ctx.user.id));
  }

  const [rawEntries, rawHeads, rawSubtypes, rawPms, rawAccounts, members, units] = await Promise.all([
    tdb.select(tables.journalEntries, and(...entryConditions)),
    tdb.select(tables.heads),
    tdb.select(tables.headSubtypes),
    tdb.select(tables.paymentMethods),
    tdb.select(tables.ledgerAccounts),
    tdb.listTenantMembers(),
    listGoodsUnits(ctx, deps),
  ]);

  const entryIds = [...new Set(rawEntries.map((e) => e.id))];
  const donorIds = [...new Set(rawEntries.map((e) => e.donorId).filter((id): id is string => Boolean(id)))];
  const transferEntryIds = [...new Set(rawEntries.filter((e) => e.type === 'transfer').map((e) => e.id))];
  const goodsReceiptEntryIds = [...new Set(rawEntries.filter((e) => e.type === 'goods_receipt').map((e) => e.id))];
  const goodsMoveEntryIds = [
    ...new Set(
      rawEntries
        .filter((e) => e.type === 'goods_sale' || e.type === 'goods_distribution' || e.type === 'goods_writeoff')
        .map((e) => e.id),
    ),
  ];

  const [allLines, rawDonors, rawReceipts, rawTransfers, receiptItems, rawMovements] = await Promise.all([
    loadLinesForEntries(tdb, entryIds),
    selectInChunks(tdb, tables.donors, tables.donors.id, donorIds),
    selectInChunks(tdb, tables.receipts, tables.receipts.entryId, entryIds),
    selectInChunks(tdb, tables.interfundTransfers, tables.interfundTransfers.entryId, transferEntryIds),
    selectInChunks(tdb, tables.inventoryItems, tables.inventoryItems.receiptEntryId, goodsReceiptEntryIds),
    selectInChunks(tdb, tables.inventoryMovements, tables.inventoryMovements.entryId, goodsMoveEntryIds),
  ]);

  const movementItemIds = [...new Set(rawMovements.map((m) => m.itemId))];
  const movementItems = await selectInChunks(tdb, tables.inventoryItems, tables.inventoryItems.id, movementItemIds);
  const rawItems = [...receiptItems, ...movementItems];
  const linesByEntry = new Map<string, (typeof allLines)[number][]>();
  for (const l of allLines) {
    const arr = linesByEntry.get(l.entryId) ?? [];
    arr.push(l);
    linesByEntry.set(l.entryId, arr);
  }

  // Apply fundId filter (including multi-fund transfer entries whose lines touch fundId)
  const filteredEntries = rawEntries.filter((e) => {
    if (!filters.fundId) return true;
    if (e.fundId === filters.fundId) return true;
    const eLines = linesByEntry.get(e.id) ?? [];
    return eLines.some((l) => l.fundId === filters.fundId);
  });

  const { hiddenPairIds, reversedTargetIds, hiddenPairsCount } = findReversedPairsInSet(filteredEntries);
  // Out-of-range reversals mark the original row without hiding it or changing period totals.
  const unpairedEntryIds = filteredEntries
    .filter((entry) => entry.type !== 'reversal' && !reversedTargetIds.has(entry.id))
    .map((entry) => entry.id);
  for (let i = 0; i < unpairedEntryIds.length; i += CHUNK_SIZE) {
    const reversals = await tdb.select(tables.journalEntries, and(
      eq(tables.journalEntries.status, 'posted'),
      inArray(tables.journalEntries.reversesEntryId, unpairedEntryIds.slice(i, i + CHUNK_SIZE)),
    ));
    for (const reversal of reversals) {
      if (reversal.reversesEntryId) reversedTargetIds.add(reversal.reversesEntryId);
    }
  }

  const accountById = new Map(rawAccounts.map((a) => [a.id, a]));
  const fundById = new Map(rawFunds.map((f) => [f.id, f]));
  const headById = new Map(rawHeads.map((h) => [h.id, h]));
  const subtypeById = new Map(rawSubtypes.map((s) => [s.id, s]));
  const pmById = new Map(rawPms.map((p) => [p.id, p]));
  const donorById = new Map(rawDonors.map((d) => [d.id, d]));
  const receiptByEntryId = new Map(rawReceipts.map((r) => [r.entryId, r]));
  const itemByReceiptEntryId = new Map(rawItems.map((it) => [it.receiptEntryId, it]));
  const itemById = new Map(rawItems.map((it) => [it.id, it]));
  const movementByEntryId = new Map<string, (typeof rawMovements)[number]>();
  for (const m of rawMovements) {
    if (m.entryId) movementByEntryId.set(m.entryId, m);
  }
  const transferByEntryId = new Map<string, (typeof rawTransfers)[number]>();
  for (const tr of rawTransfers) {
    if (tr.entryId) transferByEntryId.set(tr.entryId, tr);
  }
  const memberById = new Map(members.map((m) => [m.userId, m.name]));
  const unitById = new Map(units.map((u) => [u.id, u]));

  let totalIncome = 0;
  let totalExpense = 0;
  let liquidInflow = 0;
  let liquidOutflow = 0;
  const incomeExpenseEntryIds = new Set<string>();

  for (const e of filteredEntries) {
    const eLines = linesByEntry.get(e.id) ?? [];
    for (const l of eLines) {
      if (filters.fundId && l.fundId !== filters.fundId) continue;
      const acc = accountById.get(l.accountId);
      if (!acc) continue;
      if (acc.type === 'income') {
        totalIncome += l.credit - l.debit;
        incomeExpenseEntryIds.add(e.id);
      } else if (acc.type === 'expense') {
        totalExpense += l.debit - l.credit;
        incomeExpenseEntryIds.add(e.id);
      } else if (LIQUID_TYPES.has(acc.type)) {
        liquidInflow += l.debit;
        liquidOutflow += l.credit;
      }
    }
  }

  const visibleEntries = [...filteredEntries]
    .filter((e) => !(filters.hideReversed && hiddenPairIds.has(e.id)))
    .sort((a, b) => {
      const cmpDate = a.entryDate.localeCompare(b.entryDate);
      if (cmpDate !== 0) return cmpDate;
      const ta = (a.postedAt ?? a.createdAt).getTime();
      const tb = (b.postedAt ?? b.createdAt).getTime();
      if (ta !== tb) return ta - tb;
      return a.id.localeCompare(b.id);
    });

  const entries: CashBookEntryDto[] = visibleEntries.map((e) => {
    const tr = e.type === 'transfer' ? transferByEntryId.get(e.id) : undefined;
    const fromFund = tr ? fundById.get(tr.fromFundId) : e.fundId ? fundById.get(e.fundId) : undefined;
    const toFund = tr ? fundById.get(tr.toFundId) : undefined;
    const head = e.headId ? headById.get(e.headId) : undefined;
    const sub = e.subtypeId ? subtypeById.get(e.subtypeId) : undefined;
    const pm = e.paymentMethodId ? pmById.get(e.paymentMethodId) : undefined;
    const donor = e.donorId ? donorById.get(e.donorId) : undefined;
    const rcpt = receiptByEntryId.get(e.id);

    const goodsItem =
      itemByReceiptEntryId.get(e.id) ??
      (() => {
        const mv = movementByEntryId.get(e.id);
        return mv ? itemById.get(mv.itemId) : undefined;
      })();
    const goodsMovement = movementByEntryId.get(e.id);
    const unit = goodsItem ? unitById.get(goodsItem.unitId) : undefined;

    return {
      id: e.id,
      entryDate: e.entryDate,
      postedAtIso: (e.postedAt ?? e.createdAt).toISOString(),
      type: e.type,
      category: classifyCashBookCategory(e.type),
      countsInIncomeExpense: incomeExpenseEntryIds.has(e.id),
      amount: e.type === 'transfer' ? Math.floor(e.amount / 2) : e.amount,
      fundId: fromFund?.id ?? e.fundId,
      fundName: fromFund?.name ?? null,
      fundNameBn: fromFund?.nameBn ?? null,
      toFundName: toFund?.name ?? null,
      toFundNameBn: toFund?.nameBn ?? null,
      headName: head?.name ?? null,
      headNameBn: head?.nameBn ?? null,
      subtypeName: sub?.name ?? null,
      subtypeNameBn: sub?.nameBn ?? null,
      paymentMethodLabel: pm?.label ?? null,
      donorName: donor?.name ?? null,
      payerName: e.payerName,
      creatorName: memberById.get(e.createdBy) ?? '',
      receiptId: rcpt?.id ?? null,
      receiptNo: rcpt?.receiptNo ?? null,
      isInKind: e.isInKind,
      isUnvaluedMemo: e.type === 'goods_receipt' && e.amount === 0,
      goodsDescription: goodsItem?.description ?? null,
      goodsQuantityMilli: goodsMovement ? goodsMovement.quantityMilli : goodsItem ? goodsItem.quantityMilli : null,
      goodsUnitName: unit?.name ?? null,
      goodsUnitNameBn: unit?.nameBn ?? null,
      isReversed: reversedTargetIds.has(e.id) || (rcpt ? rcpt.voidedByEntryId !== null : false),
      reversesEntryId: e.reversesEntryId,
      reversalReason: e.reversalReason,
      memo: e.memo,
    };
  });

  return {
    entries,
    summary: {
      totalIncome,
      totalExpense,
      netSurplus: totalIncome - totalExpense,
      liquidInflow,
      liquidOutflow,
      entryCount: entries.length,
      hiddenPairsCount: filters.hideReversed ? hiddenPairsCount : 0,
    },
  };
}

async function buildCollectorReport(
  ctx: Ctx,
  tdb: ReturnType<typeof createTenantDb>,
  filters: ResolvedReportFilters,
  isCollectorScoped: boolean,
): Promise<CollectorReportDto> {
  const baseRangeConds: SQL[] = [
    eq(tables.journalEntries.status, 'posted'),
    gte(tables.journalEntries.entryDate, filters.dateFrom),
    lte(tables.journalEntries.entryDate, filters.dateTo),
  ];

  // Query-level collector RBAC: collector ONLY queries own entries (plus reversals targeting own entries)
  const ownOrAllEntries = isCollectorScoped
    ? await tdb.select(
        tables.journalEntries,
        and(...baseRangeConds, eq(tables.journalEntries.createdBy, ctx.user.id)),
      )
    : await tdb.select(tables.journalEntries, and(...baseRangeConds));

  const reversalEntries = isCollectorScoped
    ? await tdb.select(
        tables.journalEntries,
        and(...baseRangeConds, eq(tables.journalEntries.type, 'reversal')),
      )
    : ownOrAllEntries.filter((e) => e.type === 'reversal');

  // Resolve target entries for any reversals in range
  const localEntryById = new Map(ownOrAllEntries.map((e) => [e.id, e]));
  const missingTargetIds = Array.from(
    new Set(
      reversalEntries
        .map((r) => r.reversesEntryId)
        .filter((id): id is string => Boolean(id) && !localEntryById.has(id!)),
    ),
  );

  if (missingTargetIds.length > 0) {
    for (let i = 0; i < missingTargetIds.length; i += CHUNK_SIZE) {
      const chunk = missingTargetIds.slice(i, i + CHUNK_SIZE);
      const targetCond = isCollectorScoped
        ? and(inArray(tables.journalEntries.id, chunk), eq(tables.journalEntries.createdBy, ctx.user.id))
        : inArray(tables.journalEntries.id, chunk);
      const targets = await tdb.select(tables.journalEntries, targetCond);
      for (const t of targets) {
        localEntryById.set(t.id, t);
      }
    }
  }

  // Merge entries relevant to collector report:
  // 1) income & goods_receipt in range (filtered by fundId if provided)
  // 2) reversals in range whose target is an income or goods_receipt (and for collector, createdBy === ctx.user.id)
  const relevantMap = new Map<string, (typeof ownOrAllEntries)[number]>();
  for (const e of ownOrAllEntries) {
    if (e.type !== 'income' && e.type !== 'goods_receipt') continue;
    if (filters.fundId && e.fundId !== filters.fundId) continue;
    relevantMap.set(e.id, e);
  }
  for (const rev of reversalEntries) {
    if (!rev.reversesEntryId) continue;
    const target = localEntryById.get(rev.reversesEntryId);
    if (!target) continue;
    if (isCollectorScoped && target.createdBy !== ctx.user.id) continue;
    if (target.type !== 'income' && target.type !== 'goods_receipt') continue;
    if (filters.fundId && target.fundId !== filters.fundId) continue;
    relevantMap.set(rev.id, rev);
  }

  const relevantEntries = Array.from(relevantMap.values());
  const { hiddenPairIds, hiddenPairsCount } = findReversedPairsInSet(relevantEntries);

  const [rawPms, members] = await Promise.all([
    tdb.select(tables.paymentMethods),
    tdb.listTenantMembers(),
  ]);
  const pmById = new Map(rawPms.map((p) => [p.id, p]));
  const memberById = new Map(members.map((m) => [m.userId, m]));

  interface CollectorAcc {
    userId: string;
    totalAmount: number;
    cashIncomeAmount: number;
    valuedGoodsAmount: number;
    unvaluedGoodsCount: number;
    visibleEntryCount: number;
    methods: Map<string, CollectorMethodBreakdownDto>;
  }

  const byUser = new Map<string, CollectorAcc>();
  const totalMethods = new Map<string, CollectorMethodBreakdownDto>();

  const getOrInitUser = (userId: string): CollectorAcc => {
    let acc = byUser.get(userId);
    if (!acc) {
      acc = {
        userId,
        totalAmount: 0,
        cashIncomeAmount: 0,
        valuedGoodsAmount: 0,
        unvaluedGoodsCount: 0,
        visibleEntryCount: 0,
        methods: new Map(),
      };
      byUser.set(userId, acc);
    }
    return acc;
  };

  const addMethodDelta = (
    map: Map<string, CollectorMethodBreakdownDto>,
    pmId: string | null,
    pmType: string,
    label: string,
    amountDelta: number,
    countDelta: number,
  ) => {
    const key = pmId ?? `__${pmType}__`;
    let row = map.get(key);
    if (!row) {
      row = { paymentMethodId: pmId, paymentMethodType: pmType, label, amount: 0, count: 0 };
      map.set(key, row);
    }
    row.amount += amountDelta;
    row.count += countDelta;
  };

  let grandTotal = 0;
  let grandCashIncome = 0;
  let grandValuedGoods = 0;
  let grandUnvaluedCount = 0;
  let grandVisibleCount = 0;

  for (const e of relevantEntries) {
    const isReversal = e.type === 'reversal';
    const source = isReversal ? localEntryById.get(e.reversesEntryId!)! : e;
    const sign = isReversal ? -1 : 1;
    const collectorUserId = source.createdBy;
    const isHidden = filters.hideReversed && hiddenPairIds.has(e.id);
    const countDelta = isHidden ? 0 : 1;

    const uAcc = getOrInitUser(collectorUserId);
    uAcc.visibleEntryCount += countDelta;
    grandVisibleCount += countDelta;

    if (source.type === 'goods_receipt') {
      if (source.amount > 0) {
        const amt = sign * e.amount;
        uAcc.totalAmount += amt;
        uAcc.valuedGoodsAmount += amt;
        grandTotal += amt;
        grandValuedGoods += amt;
        addMethodDelta(uAcc.methods, null, 'goods', 'goods', amt, countDelta);
        addMethodDelta(totalMethods, null, 'goods', 'goods', amt, countDelta);
      } else {
        uAcc.unvaluedGoodsCount += sign;
        grandUnvaluedCount += sign;
      }
    } else {
      const amt = sign * e.amount;
      uAcc.totalAmount += amt;
      uAcc.cashIncomeAmount += amt;
      grandTotal += amt;
      grandCashIncome += amt;
      const pm = source.paymentMethodId ? pmById.get(source.paymentMethodId) : undefined;
      const pmType = pm?.type ?? 'cash';
      const pmLabel = pm?.label ?? 'Cash';
      addMethodDelta(uAcc.methods, source.paymentMethodId, pmType, pmLabel, amt, countDelta);
      addMethodDelta(totalMethods, source.paymentMethodId, pmType, pmLabel, amt, countDelta);
    }
  }

  const collectors: CollectorReportRowDto[] = [];
  for (const acc of byUser.values()) {
    if (filters.hideReversed && acc.visibleEntryCount === 0 && acc.totalAmount === 0 && acc.unvaluedGoodsCount === 0) {
      continue;
    }
    const m = memberById.get(acc.userId);
    collectors.push({
      userId: acc.userId,
      name: m?.name ?? acc.userId,
      role: m?.role ?? 'collector',
      totalAmount: acc.totalAmount,
      cashIncomeAmount: acc.cashIncomeAmount,
      valuedGoodsAmount: acc.valuedGoodsAmount,
      unvaluedGoodsCount: acc.unvaluedGoodsCount,
      entryCount: acc.visibleEntryCount,
      byPaymentMethod: Array.from(acc.methods.values()).sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label)),
    });
  }
  collectors.sort((a, b) => b.totalAmount - a.totalAmount || a.name.localeCompare(b.name));

  return {
    collectors,
    totals: {
      totalAmount: grandTotal,
      cashIncomeAmount: grandCashIncome,
      valuedGoodsAmount: grandValuedGoods,
      unvaluedGoodsCount: grandUnvaluedCount,
      entryCount: grandVisibleCount,
      byPaymentMethod: Array.from(totalMethods.values()).sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label)),
    },
    hiddenPairsCount: filters.hideReversed ? hiddenPairsCount : 0,
  };
}

async function buildPledgeReport(
  tdb: ReturnType<typeof createTenantDb>,
  rawFunds: (typeof tables.funds.$inferSelect)[],
  filters: ResolvedReportFilters,
  today: string,
): Promise<PledgeMatrixReportDto> {
  const [rawPledges, rawPeriods, rawDonors, rawHeads, rawSubtypes] = await Promise.all([
    tdb.select(tables.pledges),
    tdb.select(tables.pledgePeriods),
    tdb.select(tables.donors),
    tdb.select(tables.heads),
    tdb.select(tables.headSubtypes),
  ]);

  const fundById = new Map(rawFunds.map((f) => [f.id, f]));
  const donorById = new Map(rawDonors.map((d) => [d.id, d]));
  const headById = new Map(rawHeads.map((h) => [h.id, h]));
  const subtypeById = new Map(rawSubtypes.map((s) => [s.id, s]));

  const periodsByPledge = new Map<string, (typeof rawPeriods)[number][]>();
  for (const pp of rawPeriods) {
    const arr = periodsByPledge.get(pp.pledgeId) ?? [];
    arr.push(pp);
    periodsByPledge.set(pp.pledgeId, arr);
  }

  const monthLabels = getIntlMonthLabels(filters.year, filters.locale);
  const currentPeriodMonthly = today.slice(0, 7);
  const currentPeriodYearly = today.slice(0, 4);

  const statusRank = (s: PledgeStatus) => (s === 'active' ? 0 : s === 'paused' ? 1 : s === 'completed' ? 2 : 3);

  const filteredPledges = [...rawPledges]
    .filter((pl) => !filters.fundId || pl.fundId === filters.fundId)
    .sort((a, b) => statusRank(a.status) - statusRank(b.status) || b.createdAt.getTime() - a.createdAt.getTime());

  let totalDue = 0;
  let totalPaid = 0;
  let totalArrears = 0;
  let arrearsPeriodsCount = 0;

  const pledges: PledgeReportRowDto[] = filteredPledges.map((pl) => {
    const donor = donorById.get(pl.donorId);
    const fund = fundById.get(pl.fundId);
    const head = headById.get(pl.headId);
    const subtype = pl.subtypeId ? subtypeById.get(pl.subtypeId) : undefined;
    const curPeriod = pl.frequency === 'monthly' ? currentPeriodMonthly : currentPeriodYearly;

    const plPeriods = periodsByPledge.get(pl.id) ?? [];
    const byPeriodStr = new Map(plPeriods.map((p) => [p.period, p]));
    const targetPeriods =
      pl.frequency === 'monthly' ? monthLabels.map((m) => m.period) : [String(filters.year).padStart(4, '0')];

    let yearDueAmount = 0;
    let yearPaidAmount = 0;
    const { count: yearArrearsCount, amount: yearArrearsAmount } = getPledgeArrears(pl, plPeriods, today, filters.year);

    const cells: PledgeReportCellDto[] = targetPeriods.map((periodStr) => {
      const existing = byPeriodStr.get(periodStr);
      let rawStatus: MatrixCellStatus;
      let dueAmount = 0;
      let paidAmount = 0;

      if (periodStr < pl.startPeriod || (pl.endPeriod && periodStr > pl.endPeriod)) {
        rawStatus = 'not_yet';
      } else if (existing) {
        rawStatus = existing.status;
        dueAmount = existing.dueAmount;
        paidAmount = existing.paidAmount;
      } else if (pl.status === 'paused' || pl.status === 'cancelled') {
        rawStatus = 'waived';
      } else if (pl.status === 'active' && periodStr <= curPeriod) {
        rawStatus = 'unpaid';
        dueAmount = pl.amount;
        paidAmount = 0;
      } else {
        rawStatus = 'not_yet';
      }

      const status = mapMatrixStatus(rawStatus);
      if (status === 'paid' || status === 'partial' || status === 'unpaid') {
        yearDueAmount += dueAmount;
        yearPaidAmount += paidAmount;
      }

      return { period: periodStr, dueAmount, paidAmount, status };
    });

    totalDue += yearDueAmount;
    totalPaid += yearPaidAmount;
    totalArrears += yearArrearsAmount;
    arrearsPeriodsCount += yearArrearsCount;

    return {
      pledgeId: pl.id,
      donorId: pl.donorId,
      donorCode: donor?.donorCode ?? '',
      donorName: donor?.name ?? '',
      donorNameBn: donor?.nameBn ?? null,
      fundId: pl.fundId,
      fundName: fund?.name ?? '',
      fundNameBn: fund?.nameBn ?? null,
      headName: head?.name ?? '',
      headNameBn: head?.nameBn ?? null,
      subtypeName: subtype?.name ?? null,
      subtypeNameBn: subtype?.nameBn ?? null,
      frequency: pl.frequency,
      amount: pl.amount,
      startPeriod: pl.startPeriod,
      endPeriod: pl.endPeriod,
      status: pl.status,
      yearDueAmount,
      yearPaidAmount,
      yearArrearsAmount,
      yearArrearsCount,
      cells,
    };
  });

  return {
    year: filters.year,
    monthLabels,
    pledges,
    summary: {
      totalPledges: pledges.length,
      totalDue,
      totalPaid,
      totalArrears,
      arrearsPeriodsCount,
    },
  };
}

async function buildGoodsReport(
  ctx: Ctx,
  tdb: ReturnType<typeof createTenantDb>,
  deps: TenantDbDeps,
  rawFunds: (typeof tables.funds.$inferSelect)[],
  filters: ResolvedReportFilters,
): Promise<GoodsRegisterReportDto> {
  const [rawItems, rawMovements, rawEntries, rawHeads, rawDonors, rawReceipts, units] = await Promise.all([
    tdb.select(tables.inventoryItems),
    tdb.select(tables.inventoryMovements),
    tdb.select(tables.journalEntries, eq(tables.journalEntries.status, 'posted')),
    tdb.select(tables.heads),
    tdb.select(tables.donors),
    tdb.select(tables.receipts),
    listGoodsUnits(ctx, deps),
  ]);

  const fundById = new Map(rawFunds.map((f) => [f.id, f]));
  const headById = new Map(rawHeads.map((h) => [h.id, h]));
  const donorById = new Map(rawDonors.map((d) => [d.id, d]));
  const entryById = new Map(rawEntries.map((e) => [e.id, e]));
  const receiptByEntryId = new Map(rawReceipts.map((r) => [r.entryId, r]));
  const unitById = new Map(units.map((u) => [u.id, u]));

  const reversedTargetIds = new Set<string>();
  const goodsEntriesInRange: (typeof rawEntries)[number][] = [];
  for (const e of rawEntries) {
    if (e.type === 'reversal' && e.reversesEntryId) {
      reversedTargetIds.add(e.reversesEntryId);
    }
    if (e.entryDate >= filters.dateFrom && e.entryDate <= filters.dateTo) {
      if (e.type === 'goods_receipt' && (!filters.fundId || e.fundId === filters.fundId)) {
        goodsEntriesInRange.push(e);
      } else if (e.type === 'reversal' && e.reversesEntryId) {
        const target = entryById.get(e.reversesEntryId);
        if (target && target.type === 'goods_receipt' && (!filters.fundId || target.fundId === filters.fundId)) {
          goodsEntriesInRange.push(e);
        }
      }
    }
  }
  const { hiddenPairIds, hiddenPairsCount } = findReversedPairsInSet(goodsEntriesInRange);

  const movementsByItem = new Map<string, (typeof rawMovements)[number][]>();
  for (const m of rawMovements) {
    const arr = movementsByItem.get(m.itemId) ?? [];
    arr.push(m);
    movementsByItem.set(m.itemId, arr);
  }

  let valuedItemsCount = 0;
  let unvaluedMemoCount = 0;
  let totalEstimatedValue = 0;
  let totalRemainingBookValue = 0;
  let totalDisposalsBookValueOut = 0;
  let totalSaleProceeds = 0;

  const items: GoodsReportItemDto[] = [];

  for (const item of rawItems) {
    if (filters.fundId && item.fundId !== filters.fundId) continue;

    const receiptEntry = entryById.get(item.receiptEntryId);
    const receiptDate = receiptEntry?.entryDate ?? toEntryDate(item.createdAt);
    const receiptInRange = receiptDate >= filters.dateFrom && receiptDate <= filters.dateTo;

    const rcpt = receiptByEntryId.get(item.receiptEntryId);
    const isReversed = reversedTargetIds.has(item.receiptEntryId) || (rcpt ? rcpt.voidedByEntryId !== null : false);
    if (filters.hideReversed && hiddenPairIds.has(item.receiptEntryId)) {
      continue;
    }

    const itemMovements = movementsByItem.get(item.id) ?? [];
    const movementsInRange: GoodsReportMovementDto[] = [];
    for (const m of itemMovements) {
      const mEntry = m.entryId ? entryById.get(m.entryId) : undefined;
      const mDate = mEntry?.entryDate ?? toEntryDate(m.createdAt);
      if (mDate < filters.dateFrom || mDate > filters.dateTo) continue;

      if (m.type !== 'store') {
        totalDisposalsBookValueOut += m.bookValueOut;
        if (m.type === 'sell') totalSaleProceeds += m.proceeds;
      }

      movementsInRange.push({
        id: m.id,
        type: m.type,
        date: mDate,
        quantityMilli: m.quantityMilli,
        bookValueOut: m.bookValueOut,
        proceeds: m.proceeds,
        note: m.note,
      });
    }

    if (!receiptInRange && movementsInRange.length === 0) continue;

    const fund = fundById.get(item.fundId);
    const head = receiptEntry?.headId ? headById.get(receiptEntry.headId) : undefined;
    const donor = item.donorId ? donorById.get(item.donorId) : undefined;
    const unit = unitById.get(item.unitId);
    const isValued = item.estimatedValue !== null && item.estimatedValue > 0;

    if (isValued) {
      valuedItemsCount++;
      if (receiptInRange) totalEstimatedValue += item.estimatedValue ?? 0;
    } else {
      unvaluedMemoCount++;
    }
    totalRemainingBookValue += item.bookValue;

    movementsInRange.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

    items.push({
      id: item.id,
      description: item.description,
      fundId: item.fundId,
      fundCode: fund?.code ?? '',
      fundName: fund?.name ?? '',
      fundNameBn: fund?.nameBn ?? null,
      headName: head?.name ?? '',
      headNameBn: head?.nameBn ?? null,
      donorName: donor?.name ?? null,
      donorNameBn: donor?.nameBn ?? null,
      payerName: receiptEntry?.payerName ?? null,
      receiptEntryId: item.receiptEntryId,
      receiptDate,
      receiptNo: rcpt?.receiptNo ?? null,
      quantityMilli: item.quantityMilli,
      remainingMilli: item.remainingMilli,
      unitCode: unit?.code ?? '',
      unitName: unit?.name ?? '',
      unitNameBn: unit?.nameBn ?? '',
      isValued,
      estimatedValue: item.estimatedValue,
      remainingBookValue: item.bookValue,
      status: item.status,
      location: item.location,
      isReversed,
      movementsInRange,
    });
  }

  items.sort((a, b) => b.receiptDate.localeCompare(a.receiptDate) || b.id.localeCompare(a.id));

  return {
    items,
    summary: {
      totalItemsCount: items.length,
      valuedItemsCount,
      unvaluedMemoCount,
      totalEstimatedValue,
      totalRemainingBookValue,
      totalDisposalsBookValueOut,
      totalSaleProceeds,
      hiddenPairsCount: filters.hideReversed ? hiddenPairsCount : 0,
    },
  };
}

async function buildTransferReport(
  tdb: ReturnType<typeof createTenantDb>,
  rawFunds: (typeof tables.funds.$inferSelect)[],
  filters: ResolvedReportFilters,
): Promise<TransferRegisterReportDto> {
  const [rawTransfers, rawAccounts, rawPms, rawEntries, members] = await Promise.all([
    tdb.select(tables.interfundTransfers),
    tdb.select(tables.ledgerAccounts),
    tdb.select(tables.paymentMethods),
    tdb.select(tables.journalEntries, eq(tables.journalEntries.type, 'transfer')),
    tdb.listTenantMembers(),
  ]);

  const fundById = new Map(rawFunds.map((f) => [f.id, f]));
  const accountById = new Map(rawAccounts.map((a) => [a.id, a]));
  const pmById = new Map(rawPms.map((p) => [p.id, p]));
  const cashPm = rawPms.find((p) => p.type === 'cash' && p.isActive) ?? rawPms.find((p) => p.type === 'cash');
  const entryById = new Map(rawEntries.map((e) => [e.id, e]));
  const memberById = new Map(members.map((m) => [m.userId, m.name]));

  const resolveAccountLabel = (accountId: string): string => {
    const acc = accountById.get(accountId);
    if (!acc) return '';
    if (acc.paymentMethodId) return pmById.get(acc.paymentMethodId)?.label ?? acc.name;
    if (acc.type === 'asset_cash' && cashPm) return cashPm.label;
    return acc.name;
  };

  let postedCount = 0;
  let pendingCount = 0;
  let rejectedCount = 0;
  let cancelledCount = 0;
  let postedAmount = 0;
  let pendingAmount = 0;

  const transfers: TransferReportItemDto[] = [];

  for (const t of rawTransfers) {
    if (filters.fundId && t.fromFundId !== filters.fundId && t.toFundId !== filters.fundId) continue;

    const entry = t.entryId ? entryById.get(t.entryId) : undefined;
    const transferDate = entry?.entryDate ?? toEntryDate(t.createdAt);
    if (transferDate < filters.dateFrom || transferDate > filters.dateTo) continue;

    if (t.status === 'posted') {
      postedCount++;
      postedAmount += t.amount;
    } else if (t.status === 'pending_approval') {
      pendingCount++;
      pendingAmount += t.amount;
    } else if (t.status === 'rejected') {
      rejectedCount++;
    } else if (t.status === 'cancelled') {
      cancelledCount++;
    }

    const ff = fundById.get(t.fromFundId);
    const tf = fundById.get(t.toFundId);

    transfers.push({
      id: t.id,
      transferDate,
      fromFundId: t.fromFundId,
      fromFundCode: ff?.code ?? '',
      fromFundName: ff?.name ?? '',
      fromFundNameBn: ff?.nameBn ?? null,
      fromFundRestricted: ff?.isRestricted ?? false,
      toFundId: t.toFundId,
      toFundCode: tf?.code ?? '',
      toFundName: tf?.name ?? '',
      toFundNameBn: tf?.nameBn ?? null,
      fromAccountLabel: resolveAccountLabel(t.fromAccountId),
      toAccountLabel: resolveAccountLabel(t.toAccountId),
      amount: t.amount,
      status: t.status,
      approvalMode: t.approvalMode,
      hasTamleekNote: Boolean(t.tamleekNote && trimText(t.tamleekNote).length > 0),
      tamleekNote: t.tamleekNote,
      hasTamleekAttachment: t.tamleekAttachmentId !== null,
      reason: t.reason,
      requesterName: memberById.get(t.requestedBy) ?? '',
      approverName: t.approvedBy ? (memberById.get(t.approvedBy) ?? '') : null,
      decisionNote: t.decisionNote,
    });
  }

  transfers.sort((a, b) => b.transferDate.localeCompare(a.transferDate) || b.id.localeCompare(a.id));

  return {
    transfers,
    summary: {
      totalCount: transfers.length,
      postedCount,
      pendingCount,
      rejectedCount,
      cancelledCount,
      postedAmount,
      pendingAmount,
    },
  };
}

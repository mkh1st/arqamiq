import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import { createTenantDb, tables } from '@/db/repo';

type TenantDb = ReturnType<typeof createTenantDb>;

const CHUNK_SIZE = 500;
const LIQUID_ACCOUNT_TYPES = new Set(['asset_cash', 'asset_bank', 'asset_mobile']);

/**
 * Entry types that move assets/liabilities/equity and must NEVER affect Profit & Loss.
 * Note: reversals of these types also only touch non-income/expense accounts, and we filter
 * both by entry type and by `ledger_accounts.type IN ('income', 'expense')`.
 */
const EXCLUDED_PNL_ENTRY_TYPES = new Set([
  'transfer',
  'opening_balance',
  'cash_move',
  'loan_receive',
  'loan_repay',
  'loan_give',
  'loan_collect',
]);

export interface ProfitAndLossOptions {
  dateFrom: string;
  dateTo: string;
  fundId?: string | null;
  hideReversed?: boolean;
}

export interface ProfitAndLossFundRowDto {
  fundId: string;
  code: string;
  name: string;
  nameBn: string | null;
  isRestricted: boolean;
  isActive: boolean;
  income: number;
  expense: number;
  netSurplusOrDeficit: number;
}

export interface ProfitAndLossHeadRowDto {
  headId: string;
  code: string;
  name: string;
  nameBn: string | null;
  kind: 'income' | 'expense';
  isSystem: boolean;
  totalAmount: number;
  entryCount: number;
}

export interface ProfitAndLossReportDto {
  dateFrom: string;
  dateTo: string;
  fundId: string | null;
  totalIncome: number;
  totalExpense: number;
  netSurplusOrDeficit: number;
  byFund: ProfitAndLossFundRowDto[];
  incomeHeads: ProfitAndLossHeadRowDto[];
  expenseHeads: ProfitAndLossHeadRowDto[];
  hiddenPairsCount: number;
}

export interface PositionSummaryOptions {
  fundId?: string | null;
}

export interface PositionFundRowDto {
  fundId: string;
  code: string;
  name: string;
  nameBn: string | null;
  isRestricted: boolean;
  isActive: boolean;
  cash: number;
  bank: number;
  mobile: number;
  liquidTotal: number;
  inventory: number;
  receivable: number;
  payable: number;
  netWorth: number;
  equityOpening: number;
  cumulativeIncome: number;
  cumulativeExpense: number;
  cumulativeSurplus: number;
  equityInterfund: number;
}

export interface PositionLiquidAccountDto {
  accountId: string;
  fundId: string;
  fundCode: string;
  fundName: string;
  fundNameBn: string | null;
  type: 'asset_cash' | 'asset_bank' | 'asset_mobile';
  paymentMethodId: string | null;
  label: string;
  balance: number;
}

export interface PositionPartyLoanDto {
  partyId: string;
  partyType: 'person' | 'bank' | 'org';
  name: string;
  nameBn: string | null;
  receivable: number;
  payable: number;
}

export interface PositionSummaryReportDto {
  fundId: string | null;
  cash: number;
  bank: number;
  mobile: number;
  liquidTotal: number;
  inventory: number;
  receivable: number;
  totalAssets: number;
  payable: number;
  totalLiabilities: number;
  netWorth: number;
  equityOpening: number;
  cumulativeIncome: number;
  cumulativeExpense: number;
  cumulativeSurplus: number;
  equityInterfund: number;
  totalEquity: number;
  trialBalanceSum: number;
  isBalanced: boolean;
  byFund: PositionFundRowDto[];
  liquidAccounts: PositionLiquidAccountDto[];
  partyLoans: PositionPartyLoanDto[];
}

async function loadJournalLinesChunked(
  tdb: TenantDb,
  entryIds: readonly string[],
): Promise<(typeof tables.journalLines.$inferSelect)[]> {
  if (entryIds.length === 0) return [];
  const all: (typeof tables.journalLines.$inferSelect)[] = [];
  for (let i = 0; i < entryIds.length; i += CHUNK_SIZE) {
    const chunk = entryIds.slice(i, i + CHUNK_SIZE);
    const rows = await tdb.select(tables.journalLines, inArray(tables.journalLines.entryId, chunk));
    all.push(...rows);
  }
  return all;
}

function findReversedPairs(
  entries: readonly { id: string; type: string; reversesEntryId: string | null }[],
): { hiddenPairIds: Set<string>; hiddenPairsCount: number } {
  const entryIds = new Set(entries.map((e) => e.id));
  const hiddenPairIds = new Set<string>();
  let hiddenPairsCount = 0;

  for (const e of entries) {
    if (e.type === 'reversal' && e.reversesEntryId && entryIds.has(e.reversesEntryId)) {
      hiddenPairIds.add(e.id);
      hiddenPairIds.add(e.reversesEntryId);
      hiddenPairsCount++;
    }
  }
  return { hiddenPairIds, hiddenPairsCount };
}

/**
 * Computes Profit & Loss (Income vs Expense = Surplus/Deficit) for a date range (Asia/Dhaka),
 * summing ONLY `ledger_accounts` of type `'income'` and `'expense'` on posted entries in range.
 * Strictly excludes transfers, opening balances, cash moves, and all loan operations.
 */
export async function getProfitAndLossReport(
  tdb: TenantDb,
  options: ProfitAndLossOptions,
): Promise<ProfitAndLossReportDto> {
  const fundId = options.fundId ?? null;
  const hideReversed = options.hideReversed ?? true;

  if (fundId) {
    await tdb.require(tables.funds, fundId);
  }

  const [rawFunds, rawHeads, rawAccounts, entriesInRange] = await Promise.all([
    tdb.select(tables.funds),
    tdb.select(tables.heads),
    tdb.select(tables.ledgerAccounts, inArray(tables.ledgerAccounts.type, ['income', 'expense'])),
    tdb.select(
      tables.journalEntries,
      and(
        eq(tables.journalEntries.status, 'posted'),
        gte(tables.journalEntries.entryDate, options.dateFrom),
        lte(tables.journalEntries.entryDate, options.dateTo),
      ),
    ),
  ]);

  const pnlCandidateEntries = entriesInRange.filter((e) => !EXCLUDED_PNL_ENTRY_TYPES.has(e.type));
  const lines = await loadJournalLinesChunked(
    tdb,
    pnlCandidateEntries.map((e) => e.id),
  );

  const accountById = new Map(rawAccounts.map((a) => [a.id, a]));
  const entryById = new Map(pnlCandidateEntries.map((e) => [e.id, e]));
  const headById = new Map(rawHeads.map((h) => [h.id, h]));

  // Identify entries that actually touch income/expense lines (in optional fundId) for reversal pairing
  const relevantEntries: (typeof pnlCandidateEntries)[number][] = [];
  const relevantEntryIds = new Set<string>();
  for (const line of lines) {
    if (fundId && line.fundId !== fundId) continue;
    const acc = accountById.get(line.accountId);
    if (!acc || (acc.type !== 'income' && acc.type !== 'expense')) continue;
    if (!relevantEntryIds.has(line.entryId)) {
      relevantEntryIds.add(line.entryId);
      const entry = entryById.get(line.entryId);
      if (entry) relevantEntries.push(entry);
    }
  }

  const { hiddenPairIds, hiddenPairsCount } = findReversedPairs(relevantEntries);

  let totalIncome = 0;
  let totalExpense = 0;

  const byFundMap = new Map<string, { income: number; expense: number }>();
  const byHeadMap = new Map<string, { totalAmount: number; visibleEntries: Set<string> }>();

  for (const line of lines) {
    if (fundId && line.fundId !== fundId) continue;
    const acc = accountById.get(line.accountId);
    const entry = entryById.get(line.entryId);
    if (!acc || !entry) continue;
    if (acc.type !== 'income' && acc.type !== 'expense') continue;

    const delta = acc.type === 'income' ? line.credit - line.debit : line.debit - line.credit;

    if (acc.type === 'income') totalIncome += delta;
    else totalExpense += delta;

    let fAcc = byFundMap.get(line.fundId);
    if (!fAcc) {
      fAcc = { income: 0, expense: 0 };
      byFundMap.set(line.fundId, fAcc);
    }
    if (acc.type === 'income') fAcc.income += delta;
    else fAcc.expense += delta;

    const resolvedHeadId = line.headId ?? acc.headId;
    if (!resolvedHeadId) continue;

    let hAcc = byHeadMap.get(resolvedHeadId);
    if (!hAcc) {
      hAcc = { totalAmount: 0, visibleEntries: new Set() };
      byHeadMap.set(resolvedHeadId, hAcc);
    }
    hAcc.totalAmount += delta;
    if (!(hideReversed && hiddenPairIds.has(entry.id))) {
      hAcc.visibleEntries.add(entry.id);
    }
  }

  const byFund: ProfitAndLossFundRowDto[] = [...rawFunds]
    .filter((f) => !fundId || f.id === fundId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((f) => {
      const fAcc = byFundMap.get(f.id) ?? { income: 0, expense: 0 };
      return {
        fundId: f.id,
        code: f.code,
        name: f.name,
        nameBn: f.nameBn,
        isRestricted: f.isRestricted,
        isActive: f.isActive,
        income: fAcc.income,
        expense: fAcc.expense,
        netSurplusOrDeficit: fAcc.income - fAcc.expense,
      };
    });

  const buildHeadRows = (kind: 'income' | 'expense'): ProfitAndLossHeadRowDto[] => {
    const out: ProfitAndLossHeadRowDto[] = [];
    for (const head of rawHeads) {
      if (head.kind !== kind) continue;
      const acc = byHeadMap.get(head.id);
      if (!acc) continue;
      if (hideReversed && acc.totalAmount === 0 && acc.visibleEntries.size === 0) continue;
      out.push({
        headId: head.id,
        code: head.code,
        name: head.name,
        nameBn: head.nameBn,
        kind: head.kind,
        isSystem: head.isSystem,
        totalAmount: acc.totalAmount,
        entryCount: acc.visibleEntries.size,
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
    dateFrom: options.dateFrom,
    dateTo: options.dateTo,
    fundId,
    totalIncome,
    totalExpense,
    netSurplusOrDeficit: totalIncome - totalExpense,
    byFund,
    incomeHeads: buildHeadRows('income'),
    expenseHeads: buildHeadRows('expense'),
    hiddenPairsCount: hideReversed ? hiddenPairsCount : 0,
  };
}

const LIQUID_TYPE_ORDER: Readonly<Record<'asset_cash' | 'asset_bank' | 'asset_mobile', number>> = {
  asset_cash: 0,
  asset_bank: 1,
  asset_mobile: 2,
};

/**
 * Computes the current Balance Position (Balance Sheet) from trigger-maintained `ledger_accounts`,
 * matching `v_fund_balances` and reconciling Assets - Liabilities === Opening Equity + Cumulative Surplus + Interfund Equity
 * (and trial balance = 0).
 */
export async function getPositionSummaryReport(
  tdb: TenantDb,
  options: PositionSummaryOptions = {},
): Promise<PositionSummaryReportDto> {
  const fundId = options.fundId ?? null;
  if (fundId) {
    await tdb.require(tables.funds, fundId);
  }

  const [rawFunds, rawAccounts, rawPms, rawParties] = await Promise.all([
    tdb.select(tables.funds),
    tdb.select(tables.ledgerAccounts, fundId ? eq(tables.ledgerAccounts.fundId, fundId) : undefined),
    tdb.select(tables.paymentMethods),
    tdb.select(tables.parties),
  ]);

  const sortedFunds = [...rawFunds]
    .filter((f) => !fundId || f.id === fundId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
  const fundById = new Map(sortedFunds.map((f) => [f.id, f]));
  const fundOrderById = new Map(sortedFunds.map((f, idx) => [f.id, idx]));

  const pmById = new Map(rawPms.map((p) => [p.id, p]));
  const cashPm = rawPms.find((p) => p.type === 'cash' && p.isActive) ?? rawPms.find((p) => p.type === 'cash');
  const partyById = new Map(rawParties.map((p) => [p.id, p]));

  interface FundBucket {
    cash: number;
    bank: number;
    mobile: number;
    inventory: number;
    receivable: number;
    payable: number;
    equityOpening: number;
    cumulativeIncome: number;
    cumulativeExpense: number;
    equityInterfund: number;
  }

  const fundBuckets = new Map<string, FundBucket>();
  const ensureFundBucket = (fId: string): FundBucket => {
    let b = fundBuckets.get(fId);
    if (!b) {
      b = {
        cash: 0,
        bank: 0,
        mobile: 0,
        inventory: 0,
        receivable: 0,
        payable: 0,
        equityOpening: 0,
        cumulativeIncome: 0,
        cumulativeExpense: 0,
        equityInterfund: 0,
      };
      fundBuckets.set(fId, b);
    }
    return b;
  };

  const partyBuckets = new Map<string, { receivable: number; payable: number }>();
  const ensurePartyBucket = (pId: string) => {
    let pb = partyBuckets.get(pId);
    if (!pb) {
      pb = { receivable: 0, payable: 0 };
      partyBuckets.set(pId, pb);
    }
    return pb;
  };

  let cash = 0;
  let bank = 0;
  let mobile = 0;
  let inventory = 0;
  let receivable = 0;
  let payable = 0;
  let equityOpening = 0;
  let cumulativeIncome = 0;
  let cumulativeExpense = 0;
  let equityInterfund = 0;
  let trialBalanceSum = 0;

  const liquidAccounts: PositionLiquidAccountDto[] = [];

  for (const acc of rawAccounts) {
    trialBalanceSum += acc.balance;
    const fb = ensureFundBucket(acc.fundId);

    switch (acc.type) {
      case 'asset_cash':
        cash += acc.balance;
        fb.cash += acc.balance;
        break;
      case 'asset_bank':
        bank += acc.balance;
        fb.bank += acc.balance;
        break;
      case 'asset_mobile':
        mobile += acc.balance;
        fb.mobile += acc.balance;
        break;
      case 'asset_inventory':
        inventory += acc.balance;
        fb.inventory += acc.balance;
        break;
      case 'asset_receivable':
        receivable += acc.balance;
        fb.receivable += acc.balance;
        if (acc.partyId) {
          ensurePartyBucket(acc.partyId).receivable += acc.balance;
        }
        break;
      case 'liability_loan':
        payable += -acc.balance;
        fb.payable += -acc.balance;
        if (acc.partyId) {
          ensurePartyBucket(acc.partyId).payable += -acc.balance;
        }
        break;
      case 'equity_opening':
        equityOpening += -acc.balance;
        fb.equityOpening += -acc.balance;
        break;
      case 'income':
        cumulativeIncome += -acc.balance;
        fb.cumulativeIncome += -acc.balance;
        break;
      case 'expense':
        cumulativeExpense += acc.balance;
        fb.cumulativeExpense += acc.balance;
        break;
      case 'equity_interfund':
        equityInterfund += -acc.balance;
        fb.equityInterfund += -acc.balance;
        break;
    }

    if (LIQUID_ACCOUNT_TYPES.has(acc.type)) {
      const f = fundById.get(acc.fundId);
      const pm = acc.paymentMethodId ? pmById.get(acc.paymentMethodId) : undefined;
      const label = pm?.label ?? (acc.type === 'asset_cash' && cashPm ? cashPm.label : acc.name);
      liquidAccounts.push({
        accountId: acc.id,
        fundId: acc.fundId,
        fundCode: f?.code ?? '',
        fundName: f?.name ?? '',
        fundNameBn: f?.nameBn ?? null,
        type: acc.type as 'asset_cash' | 'asset_bank' | 'asset_mobile',
        paymentMethodId: acc.paymentMethodId,
        label,
        balance: acc.balance,
      });
    }
  }

  liquidAccounts.sort((a, b) => {
    const fa = fundOrderById.get(a.fundId) ?? 999;
    const fb = fundOrderById.get(b.fundId) ?? 999;
    if (fa !== fb) return fa - fb;
    const ta = LIQUID_TYPE_ORDER[a.type];
    const tb = LIQUID_TYPE_ORDER[b.type];
    if (ta !== tb) return ta - tb;
    return a.label.localeCompare(b.label);
  });

  const byFund: PositionFundRowDto[] = sortedFunds.map((f) => {
    const b = fundBuckets.get(f.id) ?? {
      cash: 0,
      bank: 0,
      mobile: 0,
      inventory: 0,
      receivable: 0,
      payable: 0,
      equityOpening: 0,
      cumulativeIncome: 0,
      cumulativeExpense: 0,
      equityInterfund: 0,
    };
    const liquidTotal = b.cash + b.bank + b.mobile;
    const netWorth = liquidTotal + b.inventory + b.receivable - b.payable;
    const cumulativeSurplus = b.cumulativeIncome - b.cumulativeExpense;
    return {
      fundId: f.id,
      code: f.code,
      name: f.name,
      nameBn: f.nameBn,
      isRestricted: f.isRestricted,
      isActive: f.isActive,
      cash: b.cash,
      bank: b.bank,
      mobile: b.mobile,
      liquidTotal,
      inventory: b.inventory,
      receivable: b.receivable,
      payable: b.payable,
      netWorth,
      equityOpening: b.equityOpening,
      cumulativeIncome: b.cumulativeIncome,
      cumulativeExpense: b.cumulativeExpense,
      cumulativeSurplus,
      equityInterfund: b.equityInterfund,
    };
  });

  const partyLoans: PositionPartyLoanDto[] = [];
  for (const [partyId, pb] of partyBuckets.entries()) {
    if (pb.receivable === 0 && pb.payable === 0) continue;
    const party = partyById.get(partyId);
    if (!party) continue;
    partyLoans.push({
      partyId,
      partyType: party.type,
      name: party.name,
      nameBn: party.nameBn,
      receivable: pb.receivable,
      payable: pb.payable,
    });
  }
  partyLoans.sort((a, b) => b.receivable + b.payable - (a.receivable + a.payable) || a.name.localeCompare(b.name));

  const liquidTotal = cash + bank + mobile;
  const totalAssets = liquidTotal + inventory + receivable;
  const totalLiabilities = payable;
  const netWorth = totalAssets - payable;
  const cumulativeSurplus = cumulativeIncome - cumulativeExpense;
  const totalEquity = equityOpening + cumulativeSurplus + equityInterfund;

  return {
    fundId,
    cash,
    bank,
    mobile,
    liquidTotal,
    inventory,
    receivable,
    totalAssets,
    payable,
    totalLiabilities,
    netWorth,
    equityOpening,
    cumulativeIncome,
    cumulativeExpense,
    cumulativeSurplus,
    equityInterfund,
    totalEquity,
    trialBalanceSum,
    isBalanced: netWorth === totalEquity && trialBalanceSum === 0,
    byFund,
    liquidAccounts,
    partyLoans,
  };
}

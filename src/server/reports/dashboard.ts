import { and, eq, gte, inArray, lte, ne } from 'drizzle-orm';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { todayDhaka } from '@/lib/date';
import { can } from '@/server/auth/rbac';
import { getPledgeArrears, type PledgePeriodRow } from '@/server/ledger/pledge';

const LIQUID_TYPES = new Set(['asset_cash', 'asset_bank', 'asset_mobile']);
const CHUNK_SIZE = 500;

export interface DashboardFundBalance {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isRestricted: boolean;
  isActive: boolean;
  liquid: number;
  inventory: number;
  total: number;
}

export interface DashboardData {
  monthLabel: string;
  monthIncome: number;
  monthExpense: number;
  totalLiquid: number;
  totalInventory: number;
  pendingTransfersCount: number;
  pledgeArrearsCount: number;
  funds: DashboardFundBalance[];
  isCollectorScoped: boolean;
}

/**
 * Loads tenant dashboard summary strictly through `createTenantDb`:
 * per-fund liquid + inventory balances (matching `v_fund_balances`), current Asia/Dhaka month
 * income vs expense (excluding transfers & opening balances, netting reversals, collector-scoped
 * to own entries when lacking `report.all`), and role-gated pending transfer / pledge arrear counts.
 */
export async function getDashboardData(
  ctx: Ctx,
  deps: TenantDbDeps,
  now: Date = new Date(),
): Promise<DashboardData> {
  const tdb = createTenantDb(ctx, deps);
  const today = todayDhaka(now);
  const currentMonth = today.slice(0, 7);
  const monthStart = `${currentMonth}-01`;
  const monthEnd = `${currentMonth}-31`;

  const isCollectorScoped = !can(ctx, 'report.all', {}, now);
  const showPendingTransfers = can(ctx, 'transfer.manage', {}, now);
  const showPledgeArrears = can(ctx, 'donor.manage', {}, now);

  const entryConditions = [
    eq(tables.journalEntries.status, 'posted'),
    gte(tables.journalEntries.entryDate, monthStart),
    lte(tables.journalEntries.entryDate, monthEnd),
    ne(tables.journalEntries.type, 'transfer'),
    ne(tables.journalEntries.type, 'opening_balance'),
  ];
  if (isCollectorScoped) {
    entryConditions.push(eq(tables.journalEntries.createdBy, ctx.user.id));
  }

  const [rawFunds, rawAccounts, monthEntries, pendingTransfers, pledges, pledgePeriods] = await Promise.all([
    tdb.select(tables.funds),
    tdb.select(tables.ledgerAccounts),
    tdb.select(tables.journalEntries, and(...entryConditions)),
    showPendingTransfers
      ? tdb.select(tables.interfundTransfers, eq(tables.interfundTransfers.status, 'pending_approval'))
      : Promise.resolve([]),
    showPledgeArrears ? tdb.select(tables.pledges) : Promise.resolve([]),
    showPledgeArrears
      ? tdb.select(tables.pledgePeriods, lte(tables.pledgePeriods.period, currentMonth))
      : Promise.resolve([]),
  ]);

  const periodsByPledge = new Map<string, PledgePeriodRow[]>();
  for (const period of pledgePeriods) {
    const periods = periodsByPledge.get(period.pledgeId) ?? [];
    periods.push(period);
    periodsByPledge.set(period.pledgeId, periods);
  }

  const accountTypeById = new Map(rawAccounts.map((a) => [a.id, a.type]));
  const liquidByFund = new Map<string, number>();
  const inventoryByFund = new Map<string, number>();

  for (const acc of rawAccounts) {
    if (LIQUID_TYPES.has(acc.type)) {
      liquidByFund.set(acc.fundId, (liquidByFund.get(acc.fundId) ?? 0) + acc.balance);
    } else if (acc.type === 'asset_inventory') {
      inventoryByFund.set(acc.fundId, (inventoryByFund.get(acc.fundId) ?? 0) + acc.balance);
    }
  }

  let monthIncome = 0;
  let monthExpense = 0;

  if (monthEntries.length > 0) {
    const entryIds = monthEntries.map((e) => e.id);
    for (let i = 0; i < entryIds.length; i += CHUNK_SIZE) {
      const chunk = entryIds.slice(i, i + CHUNK_SIZE);
      const lines = await tdb.select(tables.journalLines, inArray(tables.journalLines.entryId, chunk));
      for (const line of lines) {
        const accType = accountTypeById.get(line.accountId);
        if (accType === 'income') {
          monthIncome += line.credit - line.debit;
        } else if (accType === 'expense') {
          monthExpense += line.debit - line.credit;
        }
      }
    }
  }

  const funds: DashboardFundBalance[] = [...rawFunds]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((f) => {
      const liquid = liquidByFund.get(f.id) ?? 0;
      const inventory = inventoryByFund.get(f.id) ?? 0;
      return {
        id: f.id,
        code: f.code,
        name: f.name,
        nameBn: f.nameBn,
        isRestricted: f.isRestricted,
        isActive: f.isActive,
        liquid,
        inventory,
        total: liquid + inventory,
      };
    });

  let totalLiquid = 0;
  let totalInventory = 0;
  for (const f of funds) {
    totalLiquid += f.liquid;
    totalInventory += f.inventory;
  }

  return {
    monthLabel: currentMonth,
    monthIncome,
    monthExpense,
    totalLiquid,
    totalInventory,
    pendingTransfersCount: pendingTransfers.length,
    pledgeArrearsCount: pledges.reduce(
      (total, pledge) => total + getPledgeArrears(pledge, periodsByPledge.get(pledge.id) ?? [], today).count,
      0,
    ),
    funds,
    isCollectorScoped,
  };
}

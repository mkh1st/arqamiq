import { eq } from 'drizzle-orm';
import {
  createTenantDb,
  ensureSystemGoodsUnits,
  listGoodsUnits,
  tables,
  type Ctx,
  type TenantDbDeps,
} from '@/db/repo';
import { todayDhaka } from '@/lib/date';
import type { ActiveReceiptBookRanges } from '@/lib/receipt-book-page';
import { can, effectiveRule, hasCapability } from '@/server/auth/rbac';
import { DEFAULT_BACKDATE_DAYS, DEFAULT_VOUCHER_REQUIRED_ABOVE } from '@/server/ledger/post';
import { loadUserReceiptBookRanges } from '@/server/ledger/receipt-book-page';

export interface EntryFundOption {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isDefault: boolean;
  isRestricted: boolean;
}

export interface EntryHeadOption {
  id: string;
  kind: 'income' | 'expense';
  code: string;
  name: string;
  nameBn: string | null;
  scope: 'global' | 'fund';
  allowedFundIds: string[];
}

export interface EntrySubtypeOption {
  id: string;
  headId: string;
  code: string;
  name: string;
  nameBn: string | null;
}

export interface EntryPaymentMethodOption {
  id: string;
  type: 'cash' | 'bank' | 'bkash' | 'nagad' | 'bangla_qr';
  label: string;
}

export interface GoodsUnitOption {
  id: string;
  code: string;
  name: string;
  nameBn: string;
}

export interface EntryFormOptions {
  slug: string;
  locale: 'bn' | 'en';
  writable: boolean;
  isCollector: boolean;
  canExpense: boolean;
  canIssuePin: boolean;
  today: string;
  minDate: string;
  voucherRequiredAbove: number;
  funds: EntryFundOption[];
  heads: EntryHeadOption[];
  subtypes: EntrySubtypeOption[];
  paymentMethods: EntryPaymentMethodOption[];
  goodsUnits: GoodsUnitOption[];
  receiptBookPages: ActiveReceiptBookRanges;
}

function readIntSetting(settings: Readonly<Record<string, unknown>>, key: string, fallback: number): number {
  const v = settings[key];
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : fallback;
}

function shiftEntryDate(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!) + deltaDays * 86_400_000);
  const yy = String(dt.getUTCFullYear()).padStart(4, '0');
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Loads active funds, heads (recent first, collector-scoped), sub-types, payment methods,
 * date limits, and voucher threshold for `/t/[slug]/entry`.
 */
export async function getEntryFormOptions(
  ctx: Ctx,
  deps: TenantDbDeps,
  locale: 'bn' | 'en',
  now: Date = new Date(),
): Promise<EntryFormOptions> {
  const tdb = createTenantDb(ctx, deps);
  const today = todayDhaka(now);
  const canExpense = can(ctx, 'entry.expense', {}, now);
  const incomeRule = effectiveRule(ctx, 'entry.income');
  const goodsRule = effectiveRule(ctx, 'goods.receive');
  const headScopedIncome = incomeRule === 'assignedHeadToday' || incomeRule === 'assignedHead';
  const headScopedGoods = goodsRule === 'assignedHead' || goodsRule === 'assignedHeadToday';
  const needsScopes = headScopedIncome || headScopedGoods;
  const dateLockedToday = incomeRule === 'assignedHeadToday';
  const canAnyEntry = hasCapability(ctx, 'entry.income') || canExpense || hasCapability(ctx, 'goods.receive');

  await ensureSystemGoodsUnits(deps.db);

  const [tenantMeta, rawFunds, rawHeads, rawHeadFunds, rawSubtypes, rawPms, rawScopes, rawEntries, rawUnits, receiptBookPages] = await Promise.all([
    tdb.tenantMeta(),
    tdb.select(tables.funds, eq(tables.funds.isActive, true)),
    tdb.select(tables.heads, eq(tables.heads.isActive, true)),
    tdb.select(tables.headFunds),
    tdb.select(tables.headSubtypes, eq(tables.headSubtypes.isActive, true)),
    tdb.select(tables.paymentMethods, eq(tables.paymentMethods.isActive, true)),
    needsScopes ? tdb.select(tables.memberHeadScopes, eq(tables.memberHeadScopes.membershipId, ctx.membership.id)) : Promise.resolve([]),
    tdb.select(tables.journalEntries),
    listGoodsUnits(ctx, deps),
    loadUserReceiptBookRanges(ctx, deps),
  ]);

  const headFundMap = new Map<string, string[]>();
  for (const hf of rawHeadFunds) {
    const arr = headFundMap.get(hf.headId) ?? [];
    arr.push(hf.fundId);
    headFundMap.set(hf.headId, arr);
  }

  // Recency rank from posted income/expense entries (current user's own recents first, then tenant-wide)
  const sortedRecent = rawEntries
    .filter((e) => e.status === 'posted' && (e.type === 'income' || e.type === 'expense'))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 60);

  const headRank = new Map<string, number>();
  const subtypeRank = new Map<string, number>();
  let rank = 0;
  for (const e of sortedRecent) {
    const bonus = e.createdBy === ctx.user.id ? 0 : 1000;
    const score = bonus + rank++;
    if (e.headId && !headRank.has(e.headId)) headRank.set(e.headId, score);
    if (e.subtypeId && !subtypeRank.has(e.subtypeId)) subtypeRank.set(e.subtypeId, score);
  }

  const assignedHeadIds = headScopedIncome ? new Set(rawScopes.map((s) => s.headId)) : null;

  const funds: EntryFundOption[] = rawFunds
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((f) => ({
      id: f.id,
      code: f.code,
      name: f.name,
      nameBn: f.nameBn,
      isDefault: f.isDefault,
      isRestricted: f.isRestricted,
    }));

  const heads: EntryHeadOption[] = rawHeads
    .filter((h) => !h.isSystem)
    .filter((h) => canExpense || h.kind === 'income')
    .filter((h) => h.kind !== 'income' || (hasCapability(ctx, 'entry.income') || hasCapability(ctx, 'goods.receive')) && (!assignedHeadIds || assignedHeadIds.has(h.id)))
    .sort((a, b) => {
      const ra = headRank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const rb = headRank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code);
    })
    .map((h) => ({
      id: h.id,
      kind: h.kind,
      code: h.code,
      name: h.name,
      nameBn: h.nameBn,
      scope: h.scope,
      allowedFundIds: headFundMap.get(h.id) ?? [],
    }));

  const allowedHeadIdSet = new Set(heads.map((h) => h.id));
  const subtypes: EntrySubtypeOption[] = rawSubtypes
    .filter((s) => allowedHeadIdSet.has(s.headId))
    .sort((a, b) => {
      const ra = subtypeRank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const rb = subtypeRank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code);
    })
    .map((s) => ({
      id: s.id,
      headId: s.headId,
      code: s.code,
      name: s.name,
      nameBn: s.nameBn,
    }));

  const paymentMethods: EntryPaymentMethodOption[] = rawPms
    .sort((a, b) => Number(b.type === 'cash') - Number(a.type === 'cash') || a.createdAt.getTime() - b.createdAt.getTime())
    .map((pm) => ({ id: pm.id, type: pm.type, label: pm.label }));

  const goodsUnits: GoodsUnitOption[] = rawUnits.map((u) => ({
    id: u.id,
    code: u.code,
    name: u.name,
    nameBn: u.nameBn,
  }));

  const backdateDays = readIntSetting(tenantMeta.settings, 'backdateDays', DEFAULT_BACKDATE_DAYS);
  const minDate = dateLockedToday ? today : shiftEntryDate(today, -backdateDays);
  const voucherRequiredAbove = readIntSetting(tenantMeta.settings, 'voucherRequiredAbove', DEFAULT_VOUCHER_REQUIRED_ABOVE);

  return {
    slug: ctx.tenant.slug,
    locale,
    writable: ctx.writable && canAnyEntry,
    isCollector: dateLockedToday,
    canExpense,
    canIssuePin: can(ctx, 'donor.pin.reset', {}, now),
    today,
    minDate,
    voucherRequiredAbove,
    funds,
    heads,
    subtypes,
    paymentMethods,
    goodsUnits,
    receiptBookPages,
  };
}

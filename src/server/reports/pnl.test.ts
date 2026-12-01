/**
 * Integration tests for P9-S05: Profit & Loss (`getProfitAndLossReport`) and
 * Balance Position (`getPositionSummaryReport`) + `loadReportsWorkspace` integration.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { createTenantDb, ensureSystemGoodsUnits, resolveCtx, tables, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { postCashMove } from '@/server/ledger/cashMove';
import { receiveGoods, sellGoodsItem } from '@/server/ledger/goods';
import { collectLoan, getUpcomingDueLoans, giveLoan, receiveLoan, repayLoan } from '@/server/ledger/loan';
import { postOpeningBalance } from '@/server/ledger/opening';
import { postEntry } from '@/server/ledger/post';
import { reverseEntry } from '@/server/ledger/reverse';
import { requestOrPostTransfer } from '@/server/ledger/transfers';
import { getPositionSummaryReport, getProfitAndLossReport } from './pnl';
import { loadReportsWorkspace } from './reports';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;

let adminCtxA: Ctx;
let cashierCtxA: Ctx;
let collectorCtxA: Ctx;
let adminCtxB: Ctx;

let tenantA: string;
let tenantB: string;

let gfA: string;
let mfA: string;
let cashA: string;
let bankA: string;
let mobileA: string;
let donHeadA: string;
let salaryHeadA: string;
let utilityHeadA: string;
let partyPersonA: string;
let partyBankA: string;
let unitKgId: string;

let gfB: string;
let cashB: string;
let donHeadB: string;
let salaryHeadB: string;

// 2026-11-26 20:00Z = 2026-11-27 02:00 Asia/Dhaka
const NOW = new Date('2026-11-26T20:00:00Z');
const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) =>
  (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-pnl-'));
  client = createClient({ url: `file:${path.join(dir, 'pnl.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  await ensureSystemGoodsUnits(db);

  const ts = Date.now();
  const uAdmA: CtxUser = { id: 'u-pnl-adm-a', name: 'Admin A', mobile: null, email: 'pnladma@x.com', locale: 'bn' };
  const uCashA: CtxUser = { id: 'u-pnl-csh-a', name: 'Cashier A', mobile: null, email: 'pnlcsha@x.com', locale: 'bn' };
  const uColA: CtxUser = { id: 'u-pnl-col-a', name: 'Collector A', mobile: null, email: 'pnlcola@x.com', locale: 'bn' };
  const uAdmB: CtxUser = { id: 'u-pnl-adm-b', name: 'Admin B', mobile: null, email: 'pnladmb@x.com', locale: 'bn' };

  for (const u of [uAdmA, uCashA, uColA, uAdmB]) {
    await exec(
      'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
      [u.id, u.name, u.email, ts, ts],
    );
  }

  tenantA = 'ten-pnl-a';
  tenantB = 'ten-pnl-b';
  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,status,settings,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [
      tenantA,
      'pnl-a',
      'PnL Org A',
      '+8801700000021',
      'Dhaka',
      'active',
      JSON.stringify({ backdateDays: 400 }),
      uAdmA.id,
      ts,
      ts,
    ],
  );
  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,status,settings,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [
      tenantB,
      'pnl-b',
      'PnL Org B',
      '+8801700000022',
      'Dhaka',
      'active',
      JSON.stringify({ backdateDays: 400 }),
      uAdmB.id,
      ts,
      ts,
    ],
  );

  await seedTenant(db, tenantA);
  await seedTenant(db, tenantB);

  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      'm-pnl-adm-a', tenantA, uAdmA.id, 'inst_admin', 'active', ts, ts,
      'm-pnl-csh-a', tenantA, uCashA.id, 'cashier', 'active', ts, ts,
      'm-pnl-col-a', tenantA, uColA.id, 'collector', 'active', ts, ts,
      'm-pnl-adm-b', tenantB, uAdmB.id, 'inst_admin', 'active', ts, ts,
    ],
  );

  bankA = 'pm-pnl-bank-a';
  mobileA = 'pm-pnl-bkash-a';
  await exec(
    'INSERT INTO payment_methods (id,tenant_id,type,label,is_active,created_at) VALUES (?,?,?,?,1,?),(?,?,?,?,1,?)',
    [
      bankA, tenantA, 'bank', 'Islami Bank A/C', ts,
      mobileA, tenantA, 'bkash', 'bKash Merchant', ts,
    ],
  );

  const fundsA = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantA]);
  gfA = String(fundsA.find((f) => f.code === 'GF')!.id);
  mfA = String(fundsA.find((f) => f.code === 'MF')!.id);

  const [cashRowA] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantA]);
  cashA = String(cashRowA!.id);

  const headsA = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantA]);
  donHeadA = String(headsA.find((h) => h.code === 'DONATION')!.id);
  salaryHeadA = String(headsA.find((h) => h.code === 'SALARY')!.id);
  utilityHeadA = String(headsA.find((h) => h.code === 'UTILITIES')!.id);

  await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?)', [
    tenantA,
    'm-pnl-col-a',
    donHeadA,
  ]);

  partyPersonA = 'pty-pnl-person-a';
  partyBankA = 'pty-pnl-bank-a';
  await exec(
    'INSERT INTO parties (id,tenant_id,type,name,name_bn,is_active,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?),(?,?,?,?,?,1,?,?)',
    [
      partyPersonA, tenantA, 'person', 'Karim Mia', 'করিম মিয়া', ts, ts,
      partyBankA, tenantA, 'bank', 'Al-Arafah Bank', 'আল-আরাফাহ ব্যাংক', ts, ts,
    ],
  );

  const [kgUnit] = await rows("SELECT id FROM goods_units WHERE code = 'kg'");
  unitKgId = String(kgUnit!.id);

  const fundsB = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantB]);
  gfB = String(fundsB.find((f) => f.code === 'GF')!.id);
  const [cashRowB] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantB]);
  cashB = String(cashRowB!.id);
  const headsB = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantB]);
  donHeadB = String(headsB.find((h) => h.code === 'DONATION')!.id);
  salaryHeadB = String(headsB.find((h) => h.code === 'SALARY')!.id);

  adminCtxA = (await resolveCtx(db, uAdmA, 'pnl-a'))!;
  cashierCtxA = (await resolveCtx(db, uCashA, 'pnl-a'))!;
  collectorCtxA = (await resolveCtx(db, uColA, 'pnl-a'))!;
  adminCtxB = (await resolveCtx(db, uAdmB, 'pnl-b'))!;
});

afterAll(async () => {
  try {
    client?.close();
  } catch {
    // ignore close errors
  }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // ignore Windows file lock on temp dir cleanup
  }
});

describe('P9-S05 Profit & Loss and Balance Position', () => {
  it('computes P&L from income/expense accounts, nets reversals, and excludes loans, cash_move, transfers, and opening balances', async () => {
    const deps = { db, client };

    // Opening balance on MF BEFORE any income/expense: ৳2,000 (200_000) -> MUST NOT enter P&L
    expect(
      (
        await postOpeningBalance(
          adminCtxA,
          deps,
          {
            fundId: mfA,
            amount: 200_000,
            entryDate: '2026-11-01',
            idempotencyKey: 'pnl-a-ob-mf',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    // 1. GF income ৳1,000 (2026-11-10)
    expect(
      (
        await postEntry(
          adminCtxA,
          deps,
          {
            type: 'income',
            fundId: gfA,
            headId: donHeadA,
            paymentMethodId: cashA,
            amount: 100_000,
            entryDate: '2026-11-10',
            idempotencyKey: 'pnl-a-inc-gf-1',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    // 2. GF income ৳400 (2026-11-11) + reversal (2026-11-12) -> nets to 0
    const revIncTarget = await postEntry(
      adminCtxA,
      deps,
      {
        type: 'income',
        fundId: gfA,
        headId: donHeadA,
        paymentMethodId: cashA,
        amount: 40_000,
        entryDate: '2026-11-11',
        idempotencyKey: 'pnl-a-inc-gf-rev-target',
      },
      { now: NOW },
    );
    expect(revIncTarget.ok).toBe(true);
    if (!revIncTarget.ok) throw new Error('revIncTarget failed');

    expect(
      (
        await reverseEntry(
          adminCtxA,
          deps,
          {
            entryId: revIncTarget.data.entry.id,
            reason: 'Wrong amount entered',
            idempotencyKey: 'pnl-a-inc-gf-rev',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    // 3. MF income ৳500 (2026-11-15)
    expect(
      (
        await postEntry(
          adminCtxA,
          deps,
          {
            type: 'income',
            fundId: mfA,
            headId: donHeadA,
            paymentMethodId: cashA,
            amount: 50_000,
            entryDate: '2026-11-15',
            idempotencyKey: 'pnl-a-inc-mf-1',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    // 4. GF expense ৳300 Salary (2026-11-20)
    expect(
      (
        await postEntry(
          adminCtxA,
          deps,
          {
            type: 'expense',
            fundId: gfA,
            headId: salaryHeadA,
            paymentMethodId: cashA,
            amount: 30_000,
            entryDate: '2026-11-20',
            idempotencyKey: 'pnl-a-exp-gf-1',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    // 5. GF expense ৳100 Utility (2026-11-21) + reversal (2026-11-22) -> nets to 0
    const revExpTarget = await postEntry(
      adminCtxA,
      deps,
      {
        type: 'expense',
        fundId: gfA,
        headId: utilityHeadA,
        paymentMethodId: cashA,
        amount: 10_000,
        entryDate: '2026-11-21',
        idempotencyKey: 'pnl-a-exp-gf-rev-target',
      },
      { now: NOW },
    );
    expect(revExpTarget.ok).toBe(true);
    if (!revExpTarget.ok) throw new Error('revExpTarget failed');

    expect(
      (
        await reverseEntry(
          adminCtxA,
          deps,
          {
            entryId: revExpTarget.data.entry.id,
            reason: 'Duplicate utility bill',
            idempotencyKey: 'pnl-a-exp-gf-rev',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    const tdbA = createTenantDb(adminCtxA, deps);
    const beforePnl = await getProfitAndLossReport(tdbA, {
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
      hideReversed: true,
    });

    expect(beforePnl.totalIncome).toBe(150_000);
    expect(beforePnl.totalExpense).toBe(30_000);
    expect(beforePnl.netSurplusOrDeficit).toBe(120_000);
    expect(beforePnl.hiddenPairsCount).toBe(2);
    expect(beforePnl.incomeHeads).toHaveLength(1);
    expect(beforePnl.incomeHeads[0]!.totalAmount).toBe(150_000);
    expect(beforePnl.incomeHeads[0]!.entryCount).toBe(2);
    expect(beforePnl.expenseHeads).toHaveLength(1);
    expect(beforePnl.expenseHeads[0]!.totalAmount).toBe(30_000);

    // Check hideReversed: false still nets to identical amounts
    const unhiddenPnl = await getProfitAndLossReport(tdbA, {
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
      hideReversed: false,
    });
    expect(unhiddenPnl.totalIncome).toBe(150_000);
    expect(unhiddenPnl.totalExpense).toBe(30_000);
    expect(unhiddenPnl.netSurplusOrDeficit).toBe(120_000);
    expect(unhiddenPnl.hiddenPairsCount).toBe(0);
    // Utility head shows with 0 net and 2 entries when reversals are unhidden
    const utilUnhidden = unhiddenPnl.expenseHeads.find((h) => h.headId === utilityHeadA);
    expect(utilUnhidden?.totalAmount).toBe(0);
    expect(utilUnhidden?.entryCount).toBe(2);

    // Deficit date range (2026-11-20..2026-11-20: 0 income, 30_000 salary expense -> -30_000 deficit)
    const deficitPnl = await getProfitAndLossReport(tdbA, {
      dateFrom: '2026-11-20',
      dateTo: '2026-11-20',
    });
    expect(deficitPnl.totalIncome).toBe(0);
    expect(deficitPnl.totalExpense).toBe(30_000);
    expect(deficitPnl.netSurplusOrDeficit).toBe(-30_000);

    // Now post cash_move, interfund transfer, and ALL 4 loan operations -> P&L MUST NOT CHANGE!
    expect(
      (
        await postCashMove(
          adminCtxA,
          deps,
          {
            fundId: gfA,
            fromPaymentMethodId: cashA,
            toPaymentMethodId: bankA,
            amount: 20_000,
            entryDate: '2026-11-25',
            memo: 'Deposit to bank',
            idempotencyKey: 'pnl-a-cm-bank',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    expect(
      (
        await postCashMove(
          adminCtxA,
          deps,
          {
            fundId: gfA,
            fromPaymentMethodId: cashA,
            toPaymentMethodId: mobileA,
            amount: 10_000,
            entryDate: '2026-11-25',
            memo: 'Top up bKash',
            idempotencyKey: 'pnl-a-cm-mobile',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    expect(
      (
        await requestOrPostTransfer(
          adminCtxA,
          deps,
          {
            fromFundId: gfA,
            toFundId: mfA,
            fromPaymentMethodId: cashA,
            toPaymentMethodId: cashA,
            amount: 20_000,
            reason: 'Support MF operations',
            entryDate: '2026-11-26',
            idempotencyKey: 'pnl-a-xfer-1',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    // Borrow ৳800 into GF Bank, then repay ৳300 from GF Bank (net payable = ৳500)
    const borrowed = await receiveLoan(
      adminCtxA,
      deps,
      {
        fundId: gfA,
        partyId: partyBankA,
        paymentMethodId: bankA,
        principal: 80_000,
        dueOn: '2027-01-01',
        entryDate: '2026-11-26',
        note: 'Working capital loan',
        idempotencyKey: 'pnl-a-loan-rcv',
      },
      { now: NOW },
    );
    expect(borrowed.ok).toBe(true);
    if (!borrowed.ok) throw new Error('borrow failed');

    expect(
      (
        await repayLoan(
          adminCtxA,
          deps,
          {
            loanId: borrowed.data.loan.id,
            paymentMethodId: bankA,
            amount: 30_000,
            entryDate: '2026-11-27',
            memo: 'First installment',
            idempotencyKey: 'pnl-a-loan-repay',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    // Lend ৳150 from GF Cash, then collect ৳50 into GF Cash (net receivable = ৳100)
    const lent = await giveLoan(
      adminCtxA,
      deps,
      {
        fundId: gfA,
        partyId: partyPersonA,
        paymentMethodId: cashA,
        principal: 15_000,
        entryDate: '2026-11-26',
        note: 'Staff advance',
        idempotencyKey: 'pnl-a-loan-give',
      },
      { now: NOW },
    );
    expect(lent.ok).toBe(true);
    if (!lent.ok) throw new Error('lend failed');

    expect(
      (
        await collectLoan(
          adminCtxA,
          deps,
          {
            loanId: lent.data.loan.id,
            paymentMethodId: cashA,
            amount: 5_000,
            entryDate: '2026-11-27',
            memo: 'Partial recovery',
            idempotencyKey: 'pnl-a-loan-collect',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    const afterPnl = await getProfitAndLossReport(tdbA, {
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
      hideReversed: true,
    });
    expect(afterPnl).toEqual(beforePnl);

    // Fund filter on P&L (GF only)
    const gfPnl = await getProfitAndLossReport(tdbA, {
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
      fundId: gfA,
    });
    expect(gfPnl.totalIncome).toBe(100_000);
    expect(gfPnl.totalExpense).toBe(30_000);
    expect(gfPnl.netSurplusOrDeficit).toBe(70_000);
    expect(gfPnl.byFund).toHaveLength(1);
    expect(gfPnl.byFund[0]!.fundId).toBe(gfA);
  });

  it('reconciles Position Summary (cash, bank, mobile, inventory, receivable, payable, netWorth) with v_fund_balances and trial balance = 0', async () => {
    const deps = { db, client };

    // Add valued goods receipt on GF: 10 kg Rice @ ৳500 (50_000), sell 5 kg for ৳300 (30_000) -> +5_000 GOODS_GAIN income, 25_000 remaining inventory
    const goodsRcv = await receiveGoods(
      adminCtxA,
      deps,
      {
        fundId: gfA,
        headId: donHeadA,
        description: 'Rice',
        unitId: unitKgId,
        quantityMilli: 10_000,
        estimatedValue: 50_000,
        entryDate: '2026-11-27',
        idempotencyKey: 'pnl-a-goods-rcv',
      },
      { now: NOW },
    );
    expect(goodsRcv.ok).toBe(true);
    if (!goodsRcv.ok) throw new Error('goodsRcv failed');

    expect(
      (
        await sellGoodsItem(
          adminCtxA,
          deps,
          {
            itemId: goodsRcv.data.item.id,
            quantityMilli: 5_000,
            proceeds: 30_000,
            paymentMethodId: cashA,
            entryDate: '2026-11-27',
            idempotencyKey: 'pnl-a-goods-sell',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    const tdbA = createTenantDb(adminCtxA, deps);
    const pos = await getPositionSummaryReport(tdbA);

    // Expected Tenant A liquid balances:
    // GF Cash: 100_000 - 30_000 - 20_000 (bank move) - 10_000 (mobile move) - 20_000 (xfer) - 15_000 (lend) + 5_000 (collect) + 30_000 (goods sale) = 40_000
    // MF Cash: 200_000 (opening) + 50_000 (income) + 20_000 (xfer) = 270_000
    // Total Cash = 310_000
    // GF Bank: 20_000 (cash_move) + 80_000 (borrow) - 30_000 (repay) = 70_000
    // GF Mobile: 10_000 (cash_move) = 10_000
    expect(pos.cash).toBe(310_000);
    expect(pos.bank).toBe(70_000);
    expect(pos.mobile).toBe(10_000);
    expect(pos.liquidTotal).toBe(390_000);
    expect(pos.inventory).toBe(25_000);
    expect(pos.receivable).toBe(10_000);
    expect(pos.totalAssets).toBe(425_000);
    expect(pos.payable).toBe(50_000);
    expect(pos.netWorth).toBe(375_000);

    // Equity & Trial Balance reconciliation:
    // equityOpening = 200_000 (MF)
    // cumulativeIncome = 150_000 (donations) + 50_000 (goods receipt) + 5_000 (goods gain) = 205_000
    // cumulativeExpense = 30_000 (salary)
    // cumulativeSurplus = 175_000
    // equityInterfund = 0 (across tenant)
    // totalEquity = 200_000 + 175_000 + 0 = 375_000 === netWorth!
    expect(pos.equityOpening).toBe(200_000);
    expect(pos.cumulativeIncome).toBe(205_000);
    expect(pos.cumulativeExpense).toBe(30_000);
    expect(pos.cumulativeSurplus).toBe(175_000);
    expect(pos.equityInterfund).toBe(0);
    expect(pos.totalEquity).toBe(375_000);
    expect(pos.trialBalanceSum).toBe(0);
    expect(pos.isBalanced).toBe(true);

    // Reconcile fund-by-fund against SQL view `v_fund_balances`
    const vRows = await db
      .select()
      .from(schema.vFundBalances)
      .where(eq(schema.vFundBalances.tenantId, tenantA));
    const vByFund = new Map(vRows.map((r) => [r.fundId, r]));

    for (const f of pos.byFund) {
      const vr = vByFund.get(f.fundId);
      expect(vr).toBeDefined();
      expect(f.liquidTotal).toBe(vr!.liquid);
      expect(f.inventory).toBe(vr!.inventory);
      expect(f.payable).toBe(vr!.payable);
      expect(f.receivable).toBe(vr!.receivable);
    }

    // Party loan breakdown
    expect(pos.partyLoans).toHaveLength(2);
    expect(pos.partyLoans.find((p) => p.partyId === partyBankA)?.payable).toBe(50_000);
    expect(pos.partyLoans.find((p) => p.partyId === partyPersonA)?.receivable).toBe(10_000);

    // Single-fund position filter (GF) still balances with equityInterfund = -20_000
    const gfPos = await getPositionSummaryReport(tdbA, { fundId: gfA });
    expect(gfPos.liquidTotal).toBe(40_000 + 70_000 + 10_000);
    expect(gfPos.inventory).toBe(25_000);
    expect(gfPos.receivable).toBe(10_000);
    expect(gfPos.payable).toBe(50_000);
    expect(gfPos.netWorth).toBe(105_000);
    expect(gfPos.equityInterfund).toBe(-20_000);
    expect(gfPos.totalEquity).toBe(105_000);
    expect(gfPos.trialBalanceSum).toBe(0);
    expect(gfPos.isBalanced).toBe(true);
  });

  it('enforces RBAC (Admin/Cashier allowed, Collector FORBIDDEN) and cross-tenant isolation', async () => {
    const deps = { db, client };

    // Seed Tenant B data completely isolated from Tenant A
    expect(
      (
        await postEntry(
          adminCtxB,
          deps,
          {
            type: 'income',
            fundId: gfB,
            headId: donHeadB,
            paymentMethodId: cashB,
            amount: 900_000,
            entryDate: '2026-11-27',
            idempotencyKey: 'pnl-b-inc-1',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await postEntry(
          adminCtxB,
          deps,
          {
            type: 'expense',
            fundId: gfB,
            headId: salaryHeadB,
            paymentMethodId: cashB,
            amount: 50_000,
            entryDate: '2026-11-27',
            idempotencyKey: 'pnl-b-exp-1',
          },
          { now: NOW },
        )
      ).ok,
    ).toBe(true);

    // Admin & Cashier can load 'pnl' and 'position' via workspace
    for (const ctx of [adminCtxA, cashierCtxA]) {
      const pnlRes = await loadReportsWorkspace(ctx, deps, { report: 'pnl', range: 'month' }, NOW);
      expect(pnlRes.ok).toBe(true);
      if (!pnlRes.ok || pnlRes.data.payload.kind !== 'pnl') throw new Error('expected pnl');
      expect(pnlRes.data.allowedReports).toContain('pnl');
      expect(pnlRes.data.allowedReports).toContain('position');
      // 150_000 cash donations + 50_000 valued rice + 5_000 goods sale gain = 205_000
      expect(pnlRes.data.payload.data.totalIncome).toBe(205_000);
      expect(pnlRes.data.payload.data.totalExpense).toBe(30_000);
      expect(pnlRes.data.payload.data.netSurplusOrDeficit).toBe(175_000);

      const posRes = await loadReportsWorkspace(ctx, deps, { report: 'position' }, NOW);
      expect(posRes.ok).toBe(true);
      if (!posRes.ok || posRes.data.payload.kind !== 'position') throw new Error('expected position');
      expect(posRes.data.payload.data.netWorth).toBe(375_000);
      expect(posRes.data.payload.data.isBalanced).toBe(true);
    }

    // Collector is FORBIDDEN on both 'pnl' and 'position', and tabs are omitted from allowedReports
    for (const restricted of ['pnl', 'position'] as const) {
      const denied = await loadReportsWorkspace(collectorCtxA, deps, { report: restricted, range: 'month' }, NOW);
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.code).toBe('FORBIDDEN');
    }
    const colDefault = await loadReportsWorkspace(collectorCtxA, deps, { range: 'month' }, NOW);
    expect(colDefault.ok).toBe(true);
    if (!colDefault.ok) throw new Error('expected colDefault');
    expect(colDefault.data.allowedReports).toEqual(['collector', 'cashbook']);

    // Foreign fundId rejected with NOT_FOUND
    const foreignPnl = await loadReportsWorkspace(adminCtxA, deps, { report: 'pnl', fundId: gfB }, NOW);
    expect(foreignPnl.ok).toBe(false);
    if (!foreignPnl.ok) expect(foreignPnl.code).toBe('NOT_FOUND');

    const foreignPos = await loadReportsWorkspace(adminCtxA, deps, { report: 'position', fundId: gfB }, NOW);
    expect(foreignPos.ok).toBe(false);
    if (!foreignPos.ok) expect(foreignPos.code).toBe('NOT_FOUND');

    // Tenant B sees ONLY Tenant B totals (900_000 income, 50_000 expense, 850_000 netWorth)
    const bPnl = await loadReportsWorkspace(adminCtxB, deps, { report: 'pnl', range: 'month' }, NOW);
    expect(bPnl.ok).toBe(true);
    if (!bPnl.ok || bPnl.data.payload.kind !== 'pnl') throw new Error('expected bPnl');
    expect(bPnl.data.payload.data.totalIncome).toBe(900_000);
    expect(bPnl.data.payload.data.totalExpense).toBe(50_000);
    expect(bPnl.data.payload.data.netSurplusOrDeficit).toBe(850_000);

    const bPos = await loadReportsWorkspace(adminCtxB, deps, { report: 'position' }, NOW);
    expect(bPos.ok).toBe(true);
    if (!bPos.ok || bPos.data.payload.kind !== 'position') throw new Error('expected bPos');
    expect(bPos.data.payload.data.cash).toBe(850_000);
    expect(bPos.data.payload.data.netWorth).toBe(850_000);
    expect(bPos.data.payload.data.partyLoans).toHaveLength(0);
    expect(bPos.data.payload.data.isBalanced).toBe(true);
  });

  it('reconciles a loan payment reversal across the Dhaka year boundary without changing surplus or equity', async () => {
    const deps = { db, client };
    const tdb = createTenantDb(adminCtxA, deps);
    const beforeMidnight = new Date('2026-12-31T17:59:59Z');
    const midnight = new Date('2026-12-31T18:00:00Z');
    const dayAfter = new Date('2027-01-01T18:00:00Z');
    const [beforeDue] = await getUpcomingDueLoans(adminCtxA, deps, beforeMidnight);
    expect(beforeDue).toMatchObject({ dueOn: '2027-01-01', remainingAmount: 50_000, isDueToday: false, isOverdue: false });
    if (!beforeDue) throw new Error('Expected a partially settled loan with a due date');

    const [repayment] = await tdb.select(
      tables.journalEntries,
      eq(tables.journalEntries.idempotencyKey, 'pnl-a-loan-repay'),
    );
    if (!repayment) throw new Error('Expected a loan repayment');
    const reversal = await reverseEntry(adminCtxA, deps, {
      entryId: repayment.id,
      reason: 'Repayment was entered in error',
      idempotencyKey: 'pnl-a-loan-repay-reversal',
    }, { now: midnight });
    if (!reversal.ok) throw new Error(reversal.code);

    const [dueToday] = await getUpcomingDueLoans(adminCtxA, deps, midnight);
    expect(dueToday).toMatchObject({ id: beforeDue.id, remainingAmount: 80_000, isDueToday: true, isOverdue: false });
    const [overdue] = await getUpcomingDueLoans(adminCtxA, deps, dayAfter);
    expect(overdue).toMatchObject({ id: beforeDue.id, remainingAmount: 80_000, isDueToday: false, isOverdue: true });

    const historical = await loadReportsWorkspace(adminCtxA, deps, {
      report: 'cashbook', range: 'custom', dateFrom: '2026-11-27', dateTo: '2026-11-27',
    }, midnight);
    if (!historical.ok || historical.data.payload.kind !== 'cashbook') throw new Error('Expected historical cash book');
    expect(historical.data.payload.data.entries).toContainEqual(expect.objectContaining({
      id: repayment.id, category: 'loan', countsInIncomeExpense: false, isReversed: true,
    }));

    const pinnedDaily = await loadReportsWorkspace(adminCtxA, deps, {
      report: 'cashbook', range: 'today', dateFrom: '2026-12-31', dateTo: '2026-12-31',
    }, midnight);
    if (!pinnedDaily.ok || pinnedDaily.data.payload.kind !== 'cashbook') throw new Error('Expected pinned cash book');
    expect(pinnedDaily.data.filters).toMatchObject({ range: 'today', dateFrom: '2026-12-31', dateTo: '2026-12-31' });
    expect(pinnedDaily.data.payload.data.summary.liquidInflow).toBe(0);

    for (const range of ['today', 'month', 'year'] as const) {
      const cashbook = await loadReportsWorkspace(adminCtxA, deps, { report: 'cashbook', range }, midnight);
      if (!cashbook.ok || cashbook.data.payload.kind !== 'cashbook') throw new Error('Expected cash book');
      expect(cashbook.data.today).toBe('2027-01-01');
      expect(cashbook.data.payload.data.summary).toMatchObject({
        totalIncome: 0, totalExpense: 0, netSurplus: 0, liquidInflow: 30_000, liquidOutflow: 0, entryCount: 1,
      });
      expect(cashbook.data.payload.data.entries[0]).toMatchObject({
        entryDate: '2027-01-01', reversesEntryId: repayment.id, countsInIncomeExpense: false,
      });
      const pnl = await loadReportsWorkspace(adminCtxA, deps, { report: 'pnl', range }, midnight);
      if (!pnl.ok || pnl.data.payload.kind !== 'pnl') throw new Error('Expected P&L');
      expect(pnl.data.payload.data).toMatchObject({ totalIncome: 0, totalExpense: 0, netSurplusOrDeficit: 0 });
    }

    expect(await getPositionSummaryReport(tdb)).toMatchObject({
      bank: 100_000, liquidTotal: 420_000, payable: 80_000, receivable: 10_000,
      netWorth: 375_000, totalEquity: 375_000, trialBalanceSum: 0,
    });
  });
});

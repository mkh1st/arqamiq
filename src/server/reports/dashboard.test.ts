/**
 * Integration tests for P9-S01 dashboard report service (`getDashboardData`):
 * fund liquid + inventory balances matching `v_fund_balances`, Asia/Dhaka current-month
 * income vs expense (excluding opening_balance/transfer, netting reversals), collector own-scope
 * isolation, role-gated pending transfer & pledge arrear alerts, and cross-tenant isolation.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { findActiveTenantBySlugOrAlias, resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { getDonorPortalData } from '@/server/donors/portal';
import { postOpeningBalance } from '@/server/ledger/opening';
import { postEntry } from '@/server/ledger/post';
import { reverseEntry } from '@/server/ledger/reverse';
import { getDashboardData } from './dashboard';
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
let donHeadA: string;
let officeHeadA: string;
let salaryHeadA: string;
let goodsGainHeadA: string;

let gfB: string;
let cashB: string;
let donHeadB: string;

const NOW = new Date('2026-11-26T20:00:00Z'); // 2026-11-27 02:00 Asia/Dhaka -> month '2026-11'
const DHAKA_BOUNDARY_DEC = new Date('2026-11-30T18:30:00Z'); // 2026-12-01 00:30 Asia/Dhaka -> month '2026-12'

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-dashboard-'));
  client = createClient({ url: `file:${path.join(dir, 'dash.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });

  const ts = Date.now();
  const uAdmA: CtxUser = { id: 'u-dash-adm-a', name: 'Admin A', mobile: null, email: 'adma@x.com', locale: 'bn' };
  const uCashA: CtxUser = { id: 'u-dash-csh-a', name: 'Cashier A', mobile: null, email: 'csha@x.com', locale: 'bn' };
  const uColA: CtxUser = { id: 'u-dash-col-a', name: 'Collector A', mobile: null, email: 'cola@x.com', locale: 'bn' };
  const uAdmB: CtxUser = { id: 'u-dash-adm-b', name: 'Admin B', mobile: null, email: 'admb@x.com', locale: 'bn' };

  for (const u of [uAdmA, uCashA, uColA, uAdmB]) {
    await exec('INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)', [
      u.id, u.name, u.email, ts, ts,
    ]);
  }

  tenantA = 'ten-dash-a';
  tenantB = 'ten-dash-b';
  await exec('INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', [
    tenantA, 'dash-a', 'Dash A', '+8801700000001', 'Dhaka', 'active', uAdmA.id, ts, ts,
  ]);
  await exec('INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', [
    tenantB, 'dash-b', 'Dash B', '+8801700000002', 'Dhaka', 'active', uAdmB.id, ts, ts,
  ]);

  await seedTenant(db, tenantA);
  await seedTenant(db, tenantB);

  await exec('INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)', [
    'm-dash-adm-a', tenantA, uAdmA.id, 'inst_admin', 'active', ts, ts,
    'm-dash-csh-a', tenantA, uCashA.id, 'cashier', 'active', ts, ts,
    'm-dash-col-a', tenantA, uColA.id, 'collector', 'active', ts, ts,
    'm-dash-adm-b', tenantB, uAdmB.id, 'inst_admin', 'active', ts, ts,
  ]);

  const fundsA = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantA]);
  gfA = String(fundsA.find((f) => f.code === 'GF')!.id);
  mfA = String(fundsA.find((f) => f.code === 'MF')!.id);
  const [cashRowA] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantA]);
  cashA = String(cashRowA!.id);
  const headsA = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantA]);
  donHeadA = String(headsA.find((h) => h.code === 'DONATION')!.id);
  officeHeadA = String(headsA.find((h) => h.code === 'OFFICE_INCOME')!.id);
  salaryHeadA = String(headsA.find((h) => h.code === 'SALARY')!.id);
  goodsGainHeadA = String(headsA.find((h) => h.code === 'GOODS_GAIN')!.id);

  await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?)', [tenantA, 'm-dash-col-a', donHeadA]);

  const fundsB = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantB]);
  gfB = String(fundsB.find((f) => f.code === 'GF')!.id);
  const [cashRowB] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantB]);
  cashB = String(cashRowB!.id);
  const headsB = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantB]);
  donHeadB = String(headsB.find((h) => h.code === 'DONATION')!.id);

  adminCtxA = (await resolveCtx(db, uAdmA, 'dash-a'))!;
  cashierCtxA = (await resolveCtx(db, uCashA, 'dash-a'))!;
  collectorCtxA = (await resolveCtx(db, uColA, 'dash-a'))!;
  adminCtxB = (await resolveCtx(db, uAdmB, 'dash-b'))!;
}, 60_000);

afterAll(async () => {
  client.close();
  await new Promise((r) => setTimeout(r, 200));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* temp */
  }
});

describe('getDashboardData()', () => {
  it('computes fund liquid & inventory balances matching v_fund_balances, month income/expense excluding transfers & opening balances, reversals, collector scoping, alerts, and tenant isolation', async () => {
    const deps = { db, client };

    // 1. Opening balance on GF in current month (৳1,000) -> increases liquid, must NOT count as monthIncome
    const ob = await postOpeningBalance(adminCtxA, deps, {
      fundId: gfA,
      amount: 100_000,
      entryDate: '2026-11-01',
      idempotencyKey: 'dash-ob-gf-0001',
    }, { now: NOW });
    expect(ob.ok).toBe(true);

    // 2. Prior month income (2026-10-31, backdateDays extended temporarily via settings or direct? Use backdateDays = 30!)
    // Actually update tenantA settings to allow 30-day backdate so we can post 2026-10-31 cleanly through postEntry
    await exec("UPDATE tenants SET settings = json('{\"backdateDays\":30}') WHERE id = ?", [tenantA]);
    const priorInc = await postEntry(adminCtxA, deps, {
      type: 'income',
      fundId: gfA,
      headId: officeHeadA,
      paymentMethodId: cashA,
      amount: 75_000,
      entryDate: '2026-10-31',
      idempotencyKey: 'dash-prior-inc-1',
    }, { now: NOW });
    expect(priorInc.ok).toBe(true);

    // 3. Current month income by cashier (৳500 on GF) and collector (৳300 on GF) + another ৳200 by admin on MF (later reversed!)
    const cshInc = await postEntry(cashierCtxA, deps, {
      type: 'income',
      fundId: gfA,
      headId: officeHeadA,
      paymentMethodId: cashA,
      amount: 50_000,
      entryDate: '2026-11-25',
      idempotencyKey: 'dash-csh-inc-01',
    }, { now: NOW });
    expect(cshInc.ok).toBe(true);

    const colInc = await postEntry(collectorCtxA, deps, {
      type: 'income',
      fundId: gfA,
      headId: donHeadA,
      paymentMethodId: cashA,
      amount: 30_000,
      idempotencyKey: 'dash-col-inc-01',
    }, { now: NOW });
    expect(colInc.ok).toBe(true);

    const revTargetInc = await postEntry(adminCtxA, deps, {
      type: 'income',
      fundId: mfA,
      headId: donHeadA,
      paymentMethodId: cashA,
      amount: 20_000,
      entryDate: '2026-11-26',
      idempotencyKey: 'dash-rev-tgt-01',
    }, { now: NOW });
    expect(revTargetInc.ok).toBe(true);
    if (!revTargetInc.ok) throw new Error('expected ok');

    const revInc = await reverseEntry(adminCtxA, deps, {
      entryId: revTargetInc.data.entry.id,
      reason: 'Duplicate entry',
      idempotencyKey: 'dash-rev-inc-01',
    }, { now: NOW });
    expect(revInc.ok).toBe(true);

    // 4. Current month expense by cashier (৳400 on GF) + another ৳150 expense reversed
    const exp1 = await postEntry(cashierCtxA, deps, {
      type: 'expense',
      fundId: gfA,
      headId: salaryHeadA,
      paymentMethodId: cashA,
      amount: 40_000,
      entryDate: '2026-11-27',
      idempotencyKey: 'dash-exp-000001',
    }, { now: NOW });
    expect(exp1.ok).toBe(true);

    const exp2 = await postEntry(adminCtxA, deps, {
      type: 'expense',
      fundId: gfA,
      headId: salaryHeadA,
      paymentMethodId: cashA,
      amount: 15_000,
      entryDate: '2026-11-27',
      idempotencyKey: 'dash-exp-000002',
    }, { now: NOW });
    expect(exp2.ok).toBe(true);
    if (!exp2.ok) throw new Error('expected ok');
    const revExp = await reverseEntry(adminCtxA, deps, {
      entryId: exp2.data.entry.id,
      reason: 'Wrong amount',
      idempotencyKey: 'dash-rev-exp-01',
    }, { now: NOW });
    expect(revExp.ok).toBe(true);

    // 5. Post a valued goods_receipt entry (Dr asset_inventory 25_000 / Cr GOODS_GAIN 25_000) to verify inventory breakdown + goods gain
    const ts = Date.now();
    await exec(
      'INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,payment_method_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      ['la-inv-mf-a', tenantA, mfA, 'asset_inventory', null, null, `${mfA}:asset_inventory:-`, 'MF Inventory', 0, ts],
    );
    await exec(
      'INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,payment_method_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      ['la-gain-mf-a', tenantA, mfA, 'income', goodsGainHeadA, null, `${mfA}:income:${goodsGainHeadA}`, 'MF Goods Gain', 0, ts],
    );
    await exec(
      "INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,head_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ['je-goods-a', tenantA, 'goods_receipt', 'draft', '2026-11-27', 2026, mfA, goodsGainHeadA, 25_000, 1, 'dash-goods-0001', adminCtxA.user.id, adminCtxA.actor.id, ts],
    );
    await exec(
      'INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES (?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?)',
      [
        'jl-g-1', tenantA, 'je-goods-a', 1, 'la-inv-mf-a', mfA, null, 25_000, 0,
        'jl-g-2', tenantA, 'je-goods-a', 2, 'la-gain-mf-a', mfA, goodsGainHeadA, 0, 25_000,
      ],
    );
    await exec("UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = ?", [ts, 'je-goods-a']);

    // 6. Seed a posted transfer entry (must be excluded from monthIncome/monthExpense!) and a pending_approval interfund_transfer alert
    const [gfCashAcc] = await rows("SELECT id FROM ledger_accounts WHERE tenant_id = ? AND fund_id = ? AND type = 'asset_cash'", [tenantA, gfA]);
    const [mfCashAcc] = await rows("SELECT id FROM ledger_accounts WHERE tenant_id = ? AND fund_id = ? AND type = 'asset_cash'", [tenantA, mfA]);
    const gfCashId = String(gfCashAcc!.id);
    const mfCashId = String(mfCashAcc!.id);

    await exec(
      "INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,payment_method_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?)",
      [
        'la-eq-gf-a', tenantA, gfA, 'equity_interfund', null, null, `${gfA}:equity_interfund:-`, 'GF Interfund', 0, ts,
        'la-eq-mf-a', tenantA, mfA, 'equity_interfund', null, null, `${mfA}:equity_interfund:-`, 'MF Interfund', 0, ts,
      ],
    );
    await exec(
      "INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ['je-xfer-a', tenantA, 'transfer', 'draft', '2026-11-27', 2026, null, 20_000, 0, 'dash-xfer-0001', adminCtxA.user.id, adminCtxA.actor.id, ts],
    );
    await exec(
      'INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES (?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?)',
      [
        'jl-x-1', tenantA, 'je-xfer-a', 1, 'la-eq-gf-a', gfA, null, 10_000, 0,
        'jl-x-2', tenantA, 'je-xfer-a', 2, gfCashId, gfA, null, 0, 10_000,
        'jl-x-3', tenantA, 'je-xfer-a', 3, mfCashId, mfA, null, 10_000, 0,
        'jl-x-4', tenantA, 'je-xfer-a', 4, 'la-eq-mf-a', mfA, null, 0, 10_000,
      ],
    );
    await exec("UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = ?", [ts, 'je-xfer-a']);

    // One pending_approval transfer and one cancelled transfer
    await exec(
      'INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,status,requested_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?,?)',
      [
        'ift-pend-1', tenantA, gfA, mfA, gfCashId, mfCashId, 5_000, 'Need funds for miskin', 'pending_approval', adminCtxA.user.id, ts,
        'ift-canc-1', tenantA, gfA, mfA, gfCashId, mfCashId, 5_000, 'Cancelled transfer', 'pending_approval', adminCtxA.user.id, ts,
      ],
    );
    await exec("UPDATE interfund_transfers SET status = 'cancelled', decided_at = ? WHERE id = 'ift-canc-1'", [ts]);

    // 7. Seed donor, pledge, and pledge_periods: 1 unpaid (2026-10), 1 partial (2026-11), 1 paid (2026-11), 1 future unpaid (2026-12)
    await exec('INSERT INTO donors (id,tenant_id,donor_code,name,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', [
      'don-a-1', tenantA, 'D2234567', 'Donor One', adminCtxA.user.id, ts, ts,
    ]);
    await exec(
      'INSERT INTO pledges (id,tenant_id,donor_id,fund_id,head_id,frequency,amount,start_period,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      ['plg-a-1', tenantA, 'don-a-1', gfA, donHeadA, 'monthly', 10_000, '2026-08', 'active', adminCtxA.user.id, ts, ts],
    );
    await exec(
      'INSERT INTO pledges (id,tenant_id,donor_id,fund_id,head_id,frequency,amount,start_period,end_period,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ['plg-a-year', tenantA, 'don-a-1', gfA, donHeadA, 'yearly', 10_000, '2025', '2026', 'active', adminCtxA.user.id, ts, ts],
    );
    await exec(
      'INSERT INTO pledge_periods (id,tenant_id,pledge_id,period,due_amount,paid_amount,status) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
      [
        'pp-a-1', tenantA, 'plg-a-1', '2026-10', 10_000, 0, 'unpaid',
        'pp-a-2', tenantA, 'plg-a-1', '2026-11', 10_000, 4_000, 'partial',
        'pp-a-3', tenantA, 'plg-a-1', '2026-09', 10_000, 10_000, 'paid',
        'pp-a-4', tenantA, 'plg-a-1', '2026-12', 10_000, 0, 'unpaid',
      ],
    );

    // 8. Seed Tenant B data to prove complete cross-tenant isolation
    await postEntry(adminCtxB, deps, {
      type: 'income',
      fundId: gfB,
      headId: donHeadB,
      paymentMethodId: cashB,
      amount: 999_900,
      entryDate: '2026-11-27',
      idempotencyKey: 'dash-ten-b-inc-1',
    }, { now: NOW });

    // ─── Verify Admin A ───
    const adminDash = await getDashboardData(adminCtxA, deps, NOW);
    expect(adminDash.monthLabel).toBe('2026-11');
    expect(adminDash.isCollectorScoped).toBe(false);
    // Month income: 50_000 (csh) + 30_000 (col) + 20_000 - 20_000 (reversed) + 25_000 (goods gain) = 105_000
    expect(adminDash.monthIncome).toBe(105_000);
    // Month expense: 40_000 + 15_000 - 15_000 (reversed) = 40_000
    expect(adminDash.monthExpense).toBe(40_000);
    expect(adminDash.pendingTransfersCount).toBe(1);
    expect(adminDash.pledgeArrearsCount).toBe(5); // 2 stored, 1 missing month, 2 missing years

    const portalTenant = await findActiveTenantBySlugOrAlias(db, 'dash-a');
    if (!portalTenant) throw new Error('Missing test tenant');
    const portal = await getDonorPortalData({ db }, {
      sessionId: 'arqamiq-test-session',
      expiresAt: DHAKA_BOUNDARY_DEC,
      donor: { id: 'don-a-1', tenantId: tenantA, donorCode: 'D2234567', name: 'Donor One', nameBn: null },
      tenant: portalTenant,
    }, { year: 2026 }, NOW);
    const reportYears = await Promise.all([2025, 2026].map(async (year) => {
      const result = await loadReportsWorkspace(adminCtxA, deps, { report: 'pledge', year }, NOW);
      if (!result.ok || result.data.payload.kind !== 'pledge') throw new Error('Missing pledge report');
      return result.data.payload.data.summary;
    }));
    expect(portal.summary.arrearsCount).toBe(adminDash.pledgeArrearsCount);
    expect(reportYears.reduce((sum, year) => sum + year.arrearsPeriodsCount, 0)).toBe(portal.summary.arrearsCount);
    expect(reportYears.reduce((sum, year) => sum + year.totalArrears, 0)).toBe(portal.summary.arrearsAmount);

    // Verify funds match v_fund_balances exactly!
    const viewRows = await rows('SELECT fund_id, liquid, inventory FROM v_fund_balances WHERE tenant_id = ?', [tenantA]);
    const viewById = new Map(viewRows.map((r) => [String(r.fund_id), { liquid: Number(r.liquid), inventory: Number(r.inventory) }]));
    for (const f of adminDash.funds) {
      const v = viewById.get(f.id)!;
      expect(f.liquid).toBe(v.liquid);
      expect(f.inventory).toBe(v.inventory);
      expect(f.total).toBe(v.liquid + v.inventory);
    }
    const gfDash = adminDash.funds.find((f) => f.code === 'GF')!;
    // GF liquid = 100_000 (OB) + 75_000 (Oct) + 50_000 (Nov csh) + 30_000 (Nov col) - 40_000 (exp) - 10_000 (xfer) = 205_000
    expect(gfDash.liquid).toBe(205_000);
    expect(gfDash.inventory).toBe(0);
    const mfDash = adminDash.funds.find((f) => f.code === 'MF')!;
    // MF liquid = +10_000 (xfer in), inventory = +25_000
    expect(mfDash.liquid).toBe(10_000);
    expect(mfDash.inventory).toBe(25_000);
    expect(mfDash.total).toBe(35_000);
    expect(adminDash.totalLiquid).toBe(215_000);
    expect(adminDash.totalInventory).toBe(25_000);

    // ─── Verify Cashier A ───
    const cashierDash = await getDashboardData(cashierCtxA, deps, NOW);
    expect(cashierDash.isCollectorScoped).toBe(false);
    expect(cashierDash.monthIncome).toBe(105_000);
    expect(cashierDash.monthExpense).toBe(40_000);
    expect(cashierDash.pendingTransfersCount).toBe(0); // lacks transfer.manage
    expect(cashierDash.pledgeArrearsCount).toBe(5); // has donor.manage

    // ─── Verify Collector A ───
    const collectorDash = await getDashboardData(collectorCtxA, deps, NOW);
    expect(collectorDash.isCollectorScoped).toBe(true);
    expect(collectorDash.monthIncome).toBe(30_000); // ONLY collector's own collection!
    expect(collectorDash.monthExpense).toBe(0);
    expect(collectorDash.pendingTransfersCount).toBe(0);
    expect(collectorDash.pledgeArrearsCount).toBe(0); // lacks donor.manage

    // ─── Verify Asia/Dhaka month rollover at 18:30Z ───
    const decDash = await getDashboardData(adminCtxA, deps, DHAKA_BOUNDARY_DEC);
    expect(decDash.monthLabel).toBe('2026-12');
    expect(decDash.monthIncome).toBe(0);
    expect(decDash.monthExpense).toBe(0);
    expect(decDash.pledgeArrearsCount).toBe(6); // 2026-12 is now due.

    // ─── Verify Tenant B isolation ───
    const adminDashB = await getDashboardData(adminCtxB, deps, NOW);
    expect(adminDashB.monthIncome).toBe(999_900);
    expect(adminDashB.monthExpense).toBe(0);
    expect(adminDashB.pendingTransfersCount).toBe(0);
    expect(adminDashB.pledgeArrearsCount).toBe(0);
  });
});

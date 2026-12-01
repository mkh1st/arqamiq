/**
 * Integration tests for P9-S02 Reports (`loadReportsWorkspace`):
 * - All 7 reports: fund, head, cashbook, collector, pledge, goods, transfer
 * - Head-wise reconciliation with fund totals & v_fund_balances
 * - Transfers, loans, opening balances, cash_move excluded from income/expense
 * - hideReversed ON vs OFF (both in-range pairs hidden vs cross-range reversal kept)
 * - Asia/Dhaka date range boundaries (today, month, year, custom)
 * - Goods dedicated register + unvalued 0-line memo in cashbook
 * - Collector SQL scoping (FORBIDDEN on fund/head/pledge/goods/transfer, own-only on collector/cashbook)
 * - Cross-tenant isolation for EVERY ONE of the 7 reports + foreign fundId rejection
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { ensureSystemGoodsUnits, resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { receiveGoods, sellGoodsItem } from '@/server/ledger/goods';
import { postOpeningBalance } from '@/server/ledger/opening';
import { postEntry } from '@/server/ledger/post';
import { reverseEntry } from '@/server/ledger/reverse';
import { requestOrPostTransfer } from '@/server/ledger/transfers';
import { loadReportsWorkspace, REPORT_KINDS } from './reports';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;

let adminCtxA: Ctx;
let cashierCtxA: Ctx;
let collector1CtxA: Ctx;
let collector2CtxA: Ctx;
let adminCtxB: Ctx;

let tenantA: string;
let tenantB: string;

let gfA: string;
let mfA: string;
let cashA: string;
let bkashA: string;
let donHeadA: string;
let officeHeadA: string;
let salaryHeadA: string;
let zakatSubA: string;
let sadaqahSubA: string;
let unitKgId: string;

let gfB: string;
let mfB: string;
let cashB: string;
let donHeadB: string;
let salaryHeadB: string;

// 2026-11-26 20:00Z = 2026-11-27 02:00 Asia/Dhaka
const NOW = new Date('2026-11-26T20:00:00Z');
// 2026-11-30 18:30Z = 2026-12-01 00:30 Asia/Dhaka
const DHAKA_DEC_1 = new Date('2026-11-30T18:30:00Z');

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-reports-'));
  client = createClient({ url: `file:${path.join(dir, 'reports.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  await ensureSystemGoodsUnits(db);

  const ts = Date.now();
  const uAdmA: CtxUser = { id: 'u-rep-adm-a', name: 'Admin A', mobile: null, email: 'repadma@x.com', locale: 'bn' };
  const uCashA: CtxUser = { id: 'u-rep-csh-a', name: 'Cashier A', mobile: null, email: 'repcsha@x.com', locale: 'bn' };
  const uCol1A: CtxUser = { id: 'u-rep-col1-a', name: 'Collector One', mobile: null, email: 'repcol1a@x.com', locale: 'bn' };
  const uCol2A: CtxUser = { id: 'u-rep-col2-a', name: 'Collector Two', mobile: null, email: 'repcol2a@x.com', locale: 'bn' };
  const uAdmB: CtxUser = { id: 'u-rep-adm-b', name: 'Admin B', mobile: null, email: 'repadmb@x.com', locale: 'bn' };

  for (const u of [uAdmA, uCashA, uCol1A, uCol2A, uAdmB]) {
    await exec('INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)', [
      u.id, u.name, u.email, ts, ts,
    ]);
  }

  tenantA = 'ten-rep-a';
  tenantB = 'ten-rep-b';
  await exec('INSERT INTO tenants (id,slug,name,mobile,address,status,settings,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', [
    tenantA, 'rep-a', 'Reports Org A', '+8801700000011', 'Dhaka', 'active', JSON.stringify({ backdateDays: 400 }), uAdmA.id, ts, ts,
  ]);
  await exec('INSERT INTO tenants (id,slug,name,mobile,address,status,settings,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', [
    tenantB, 'rep-b', 'Reports Org B', '+8801700000012', 'Dhaka', 'active', JSON.stringify({ backdateDays: 400 }), uAdmB.id, ts, ts,
  ]);

  await seedTenant(db, tenantA);
  await seedTenant(db, tenantB);

  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      'm-rep-adm-a', tenantA, uAdmA.id, 'inst_admin', 'active', ts, ts,
      'm-rep-csh-a', tenantA, uCashA.id, 'cashier', 'active', ts, ts,
      'm-rep-col1-a', tenantA, uCol1A.id, 'collector', 'active', ts, ts,
      'm-rep-col2-a', tenantA, uCol2A.id, 'collector', 'active', ts, ts,
      'm-rep-adm-b', tenantB, uAdmB.id, 'inst_admin', 'active', ts, ts,
    ],
  );

  // Add bKash payment method for Tenant A
  bkashA = 'pm-bkash-a';
  await exec('INSERT INTO payment_methods (id,tenant_id,type,label,is_active,created_at) VALUES (?,?,?,?,1,?)', [
    bkashA, tenantA, 'bkash', 'bKash Merchant', ts,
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

  const subsA = await rows('SELECT id, code FROM head_subtypes WHERE tenant_id = ?', [tenantA]);
  zakatSubA = String(subsA.find((s) => s.code === 'ZAKAT')!.id);
  sadaqahSubA = String(subsA.find((s) => s.code === 'SADAQAH')!.id);

  await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?),(?,?,?)', [
    tenantA, 'm-rep-col1-a', donHeadA,
    tenantA, 'm-rep-col2-a', donHeadA,
  ]);

  const [kgUnit] = await rows("SELECT id FROM goods_units WHERE code = 'kg'");
  unitKgId = String(kgUnit!.id);

  const fundsB = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantB]);
  gfB = String(fundsB.find((f) => f.code === 'GF')!.id);
  mfB = String(fundsB.find((f) => f.code === 'MF')!.id);
  const [cashRowB] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantB]);
  cashB = String(cashRowB!.id);
  const headsB = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantB]);
  donHeadB = String(headsB.find((h) => h.code === 'DONATION')!.id);
  salaryHeadB = String(headsB.find((h) => h.code === 'SALARY')!.id);

  adminCtxA = (await resolveCtx(db, uAdmA, 'rep-a'))!;
  cashierCtxA = (await resolveCtx(db, uCashA, 'rep-a'))!;
  collector1CtxA = (await resolveCtx(db, uCol1A, 'rep-a'))!;
  collector2CtxA = (await resolveCtx(db, uCol2A, 'rep-a'))!;
  adminCtxB = (await resolveCtx(db, uAdmB, 'rep-b'))!;

  // ══════════════════ SEED TENANT A DATASET ══════════════════
  const deps = { db, client };

  // 1. Opening balance on GF: ৳1,000 (2026-11-01) -> excluded from income/expense
  expect(
    (await postOpeningBalance(adminCtxA, deps, {
      fundId: gfA,
      amount: 100_000,
      entryDate: '2026-11-01',
      idempotencyKey: 'rep-a-ob-gf',
    }, { now: NOW })).ok,
  ).toBe(true);

  // 2. Prior-year entry (2025-12-15): ৳200 income on GF -> excluded from 2026 year/month/today
  expect(
    (await postEntry(adminCtxA, deps, {
      type: 'income',
      fundId: gfA,
      headId: officeHeadA,
      paymentMethodId: cashA,
      amount: 20_000,
      entryDate: '2025-12-15',
      idempotencyKey: 'rep-a-2025-inc',
    }, { now: NOW })).ok,
  ).toBe(true);

  // 3. October income (2026-10-20) ৳400 on GF, later reversed in November (2026-11-05) -> cross-range reversal!
  const octInc = await postEntry(adminCtxA, deps, {
    type: 'income',
    fundId: gfA,
    headId: donHeadA,
    subtypeId: sadaqahSubA,
    paymentMethodId: cashA,
    amount: 40_000,
    entryDate: '2026-10-20',
    idempotencyKey: 'rep-a-oct-inc',
  }, { now: NOW });
  expect(octInc.ok).toBe(true);
  if (!octInc.ok) throw new Error('octInc failed');

  expect(
    (await reverseEntry(adminCtxA, deps, {
      entryId: octInc.data.entry.id,
      reason: 'Oct entry corrected in Nov',
      idempotencyKey: 'rep-a-oct-rev',
    }, { now: new Date('2026-11-05T06:00:00Z') })).ok,
  ).toBe(true);

  // 4. November entries:
  // 4a. Cashier A income on GF (2026-11-10): ৳500 via bKash (DONATION -> ZAKAT)
  expect(
    (await postEntry(cashierCtxA, deps, {
      type: 'income',
      fundId: gfA,
      headId: donHeadA,
      subtypeId: zakatSubA,
      paymentMethodId: bkashA,
      amount: 50_000,
      entryDate: '2026-11-10',
      idempotencyKey: 'rep-a-nov-csh-bkash',
    }, { now: NOW })).ok,
  ).toBe(true);

  // 4b. Collector 1 today (2026-11-27) income on GF: ৳300 via Cash (DONATION -> SADAQAH)
  expect(
    (await postEntry(collector1CtxA, deps, {
      type: 'income',
      fundId: gfA,
      headId: donHeadA,
      subtypeId: sadaqahSubA,
      paymentMethodId: cashA,
      amount: 30_000,
      idempotencyKey: 'rep-a-nov-col1-cash',
    }, { now: NOW })).ok,
  ).toBe(true);

  // 4c. Collector 2 today (2026-11-27) income on MF: ৳250 via bKash (DONATION -> ZAKAT)
  expect(
    (await postEntry(collector2CtxA, deps, {
      type: 'income',
      fundId: mfA,
      headId: donHeadA,
      subtypeId: zakatSubA,
      paymentMethodId: bkashA,
      amount: 25_000,
      idempotencyKey: 'rep-a-nov-col2-bkash',
    }, { now: NOW })).ok,
  ).toBe(true);

  // 4d. Same-month income + reversal pair (2026-11-27): ৳150 by Cashier -> reversed by Admin
  const novPair = await postEntry(cashierCtxA, deps, {
    type: 'income',
    fundId: gfA,
    headId: officeHeadA,
    paymentMethodId: cashA,
    amount: 15_000,
    entryDate: '2026-11-27',
    idempotencyKey: 'rep-a-nov-pair-orig',
  }, { now: NOW });
  expect(novPair.ok).toBe(true);
  if (!novPair.ok) throw new Error('novPair failed');
  expect(
    (await reverseEntry(adminCtxA, deps, {
      entryId: novPair.data.entry.id,
      reason: 'Wrong head entered',
      idempotencyKey: 'rep-a-nov-pair-rev',
    }, { now: NOW })).ok,
  ).toBe(true);

  // 4e. Expense on GF (2026-11-27): ৳200 Salary
  expect(
    (await postEntry(cashierCtxA, deps, {
      type: 'expense',
      fundId: gfA,
      headId: salaryHeadA,
      paymentMethodId: cashA,
      amount: 20_000,
      entryDate: '2026-11-27',
      idempotencyKey: 'rep-a-nov-exp-sal',
    }, { now: NOW })).ok,
  ).toBe(true);

  // 5. Goods on GF:
  // 5a. Valued goods receipt by Collector 1 (2026-11-27): 10 kg Rice @ ৳600 (60_000)
  const gVal = await receiveGoods(collector1CtxA, deps, {
    fundId: gfA,
    headId: donHeadA,
    description: 'Rice',
    unitId: unitKgId,
    quantityMilli: 10_000,
    estimatedValue: 60_000,
    idempotencyKey: 'rep-a-goods-val-1',
  }, { now: NOW });
  expect(gVal.ok).toBe(true);
  if (!gVal.ok) throw new Error('gVal failed');

  // Sell half (5 kg) for ৳350 (35_000 proceeds, 30_000 book value out -> 5_000 GOODS_GAIN)
  expect(
    (await sellGoodsItem(cashierCtxA, deps, {
      itemId: gVal.data.item.id,
      quantityMilli: 5_000,
      proceeds: 35_000,
      paymentMethodId: cashA,
      entryDate: '2026-11-27',
      idempotencyKey: 'rep-a-goods-sell-1',
    }, { now: NOW })).ok,
  ).toBe(true);

  // 5b. Unvalued 0-line memo goods receipt by Collector 1 (2026-11-27): 2 kg Dates (estimatedValue = null)
  expect(
    (await receiveGoods(collector1CtxA, deps, {
      fundId: gfA,
      headId: donHeadA,
      description: 'Waqf Land Plot',
      unitId: unitKgId,
      quantityMilli: 2_000,
      estimatedValue: null,
      idempotencyKey: 'rep-a-goods-memo-1',
    }, { now: NOW })).ok,
  ).toBe(true);

  // 6. Interfund Transfers:
  // 6a. Direct transfer GF -> MF ৳100 (10_000) posted on 2026-11-27
  expect(
    (await requestOrPostTransfer(adminCtxA, deps, {
      fromFundId: gfA,
      toFundId: mfA,
      fromPaymentMethodId: cashA,
      toPaymentMethodId: cashA,
      amount: 10_000,
      entryDate: '2026-11-27',
      reason: 'Monthly miskin support',
      idempotencyKey: 'rep-a-xfer-direct-1',
    }, { now: NOW })).ok,
  ).toBe(true);

  // 6b. Pending restricted transfer MF -> GF ৳50 (5_000) with Tamleek note
  expect(
    (await requestOrPostTransfer(adminCtxA, deps, {
      fromFundId: mfA,
      toFundId: gfA,
      fromPaymentMethodId: bkashA,
      toPaymentMethodId: cashA,
      amount: 5_000,
      reason: 'Reimburse student meals',
      tamleekNote: 'Transferred ownership to eligible boarding students via committee',
      idempotencyKey: 'rep-a-xfer-pend-1',
    }, { now: NOW })).ok,
  ).toBe(true);

  // 7. Intra-fund cash_move (৳100 Cash -> bKash on GF) & Loan borrow (৳300 on GF) -> MUST NOT count as income/expense!
  const [gfCashAcc] = await rows("SELECT id FROM ledger_accounts WHERE tenant_id = ? AND fund_id = ? AND type = 'asset_cash'", [tenantA, gfA]);
  const [gfBkashAcc] = await rows("SELECT id FROM ledger_accounts WHERE tenant_id = ? AND fund_id = ? AND type = 'asset_mobile'", [tenantA, gfA]);
  await exec('INSERT INTO parties (id,tenant_id,type,name,is_active,created_at,updated_at) VALUES (?,?,?,?,1,?,?)', [
    'pty-a-1', tenantA, 'person', 'Karim Lender', ts, ts,
  ]);
  await exec(
    'INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,party_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ['la-loan-a-1', tenantA, gfA, 'liability_loan', 'pty-a-1', `${gfA}:liability_loan:pty-a-1`, 'GF Loan Karim', 0, ts],
  );
  // cash_move entry
  await exec(
    'INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ['je-cm-a', tenantA, 'cash_move', 'draft', '2026-11-27', 2026, gfA, 10_000, 0, 'rep-a-cm-1', adminCtxA.user.id, adminCtxA.actor.id, ts],
  );
  await exec(
    'INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,debit,credit) VALUES (?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?)',
    [
      'jl-cm-1', tenantA, 'je-cm-a', 1, String(gfBkashAcc!.id), gfA, 10_000, 0,
      'jl-cm-2', tenantA, 'je-cm-a', 2, String(gfCashAcc!.id), gfA, 0, 10_000,
    ],
  );
  await exec("UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = 'je-cm-a'", [ts]);

  // loan_receive entry (৳300)
  await exec(
    'INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,payment_method_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ['je-loan-a', tenantA, 'loan_receive', 'draft', '2026-11-27', 2026, gfA, cashA, 30_000, 0, 'rep-a-loan-1', adminCtxA.user.id, adminCtxA.actor.id, ts],
  );
  await exec(
    'INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,debit,credit) VALUES (?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?)',
    [
      'jl-ln-1', tenantA, 'je-loan-a', 1, String(gfCashAcc!.id), gfA, 30_000, 0,
      'jl-ln-2', tenantA, 'je-loan-a', 2, 'la-loan-a-1', gfA, 0, 30_000,
    ],
  );
  await exec("UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = 'je-loan-a'", [ts]);

  // 8. Donor & Pledge in Tenant A (2026 monthly pledge: Jan paid, Feb partial, Mar unpaid, Apr waived)
  await exec('INSERT INTO donors (id,tenant_id,donor_code,name,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', [
    'don-rep-a', tenantA, 'D0001001', 'Pledge Donor A', adminCtxA.user.id, ts, ts,
  ]);
  await exec(
    'INSERT INTO pledges (id,tenant_id,donor_id,fund_id,head_id,frequency,amount,start_period,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    ['plg-rep-a', tenantA, 'don-rep-a', gfA, donHeadA, 'monthly', 10_000, '2026-08', 'active', adminCtxA.user.id, ts, ts],
  );
  await exec(
    'INSERT INTO pledge_periods (id,tenant_id,pledge_id,period,due_amount,paid_amount,status) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      'pp-rep-1', tenantA, 'plg-rep-a', '2026-09', 10_000, 10_000, 'paid',
      'pp-rep-2', tenantA, 'plg-rep-a', '2026-10', 10_000, 4_000, 'partial',
      'pp-rep-3', tenantA, 'plg-rep-a', '2026-11', 10_000, 0, 'unpaid',
      'pp-rep-4', tenantA, 'plg-rep-a', '2026-08', 10_000, 0, 'waived',
    ],
  );

  // ══════════════════ SEED TENANT B DATASET (for cross-tenant isolation) ══════════════════
  expect(
    (await postEntry(adminCtxB, deps, {
      type: 'income',
      fundId: gfB,
      headId: donHeadB,
      paymentMethodId: cashB,
      amount: 777_700,
      entryDate: '2026-11-27',
      idempotencyKey: 'rep-b-inc-1',
    }, { now: NOW })).ok,
  ).toBe(true);
  expect(
    (await postEntry(adminCtxB, deps, {
      type: 'expense',
      fundId: gfB,
      headId: salaryHeadB,
      paymentMethodId: cashB,
      amount: 88_800,
      entryDate: '2026-11-27',
      idempotencyKey: 'rep-b-exp-1',
    }, { now: NOW })).ok,
  ).toBe(true);
  expect(
    (await receiveGoods(adminCtxB, deps, {
      fundId: gfB,
      headId: donHeadB,
      description: 'Tenant B Secret Goods',
      unitId: unitKgId,
      quantityMilli: 5_000,
      estimatedValue: 99_900,
      idempotencyKey: 'rep-b-goods-1',
    }, { now: NOW })).ok,
  ).toBe(true);
  expect(
    (await requestOrPostTransfer(adminCtxB, deps, {
      fromFundId: gfB,
      toFundId: mfB,
      fromPaymentMethodId: cashB,
      toPaymentMethodId: cashB,
      amount: 22_200,
      entryDate: '2026-11-27',
      reason: 'Tenant B Transfer',
      idempotencyKey: 'rep-b-xfer-1',
    }, { now: NOW })).ok,
  ).toBe(true);
  await exec('INSERT INTO donors (id,tenant_id,donor_code,name,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', [
    'don-rep-b', tenantB, 'D9990001', 'Tenant B Secret Donor', adminCtxB.user.id, ts, ts,
  ]);
  await exec(
    'INSERT INTO pledges (id,tenant_id,donor_id,fund_id,head_id,frequency,amount,start_period,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    ['plg-rep-b', tenantB, 'don-rep-b', gfB, donHeadB, 'monthly', 55_000, '2026-11', 'active', adminCtxB.user.id, ts, ts],
  );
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

describe('P9-S02 Reports', () => {
  it('1. Fund-wise summary matches v_fund_balances, excludes transfers/loans/cash_move from income/expense, and reconciles with head-wise totals', async () => {
    const deps = { db, client };

    const fundRes = await loadReportsWorkspace(adminCtxA, deps, { report: 'fund', range: 'month' }, NOW);
    expect(fundRes.ok).toBe(true);
    if (!fundRes.ok || fundRes.data.payload.kind !== 'fund') throw new Error('expected fund');
    const fundData = fundRes.data.payload.data;

    // Verify balances match SQLite v_fund_balances exactly
    const viewRows = await rows('SELECT fund_id, liquid, inventory, payable, receivable FROM v_fund_balances WHERE tenant_id = ?', [tenantA]);
    const viewById = new Map(viewRows.map((r) => [String(r.fund_id), r]));
    for (const f of fundData.funds) {
      const v = viewById.get(f.fundId)!;
      expect(f.liquid).toBe(Number(v.liquid));
      expect(f.inventory).toBe(Number(v.inventory));
      expect(f.payable).toBe(Number(v.payable));
      expect(f.receivable).toBe(Number(v.receivable));
      expect(f.netBalance).toBe(f.liquid + f.inventory - f.payable + f.receivable);
    }

    // GF November range income:
    // -40_000 (Oct reversal in Nov) + 50_000 (cashier) + 30_000 (col1) + 15_000 - 15_000 (nov pair) + 60_000 (valued goods) + 5_000 (goods gain) = 105_000
    const gf = fundData.funds.find((f) => f.code === 'GF')!;
    expect(gf.rangeIncome).toBe(105_000);
    expect(gf.rangeExpense).toBe(20_000); // salary
    expect(gf.transfersIn).toBe(0);
    expect(gf.transfersOut).toBe(10_000);
    expect(gf.netRangeChange).toBe(105_000 - 20_000 - 10_000);
    expect(gf.payable).toBe(30_000); // ৳300 loan_receive

    // MF November range income: +25_000 (col2), transfersIn: 10_000
    const mf = fundData.funds.find((f) => f.code === 'MF')!;
    expect(mf.rangeIncome).toBe(25_000);
    expect(mf.rangeExpense).toBe(0);
    expect(mf.transfersIn).toBe(10_000);
    expect(mf.transfersOut).toBe(0);

    // 2. Head-wise reconciliation for same range
    const headRes = await loadReportsWorkspace(adminCtxA, deps, { report: 'head', range: 'month' }, NOW);
    expect(headRes.ok).toBe(true);
    if (!headRes.ok || headRes.data.payload.kind !== 'head') throw new Error('expected head');
    const headData = headRes.data.payload.data;

    expect(headData.totalIncome).toBe(fundData.totals.rangeIncome); // 130_000
    expect(headData.totalExpense).toBe(fundData.totals.rangeExpense); // 20_000
    expect(headData.netSurplus).toBe(110_000);

    const donRow = headData.incomeHeads.find((h) => h.code === 'DONATION')!;
    // DONATION: -40_000 (Sadaqah Oct rev) + 50_000 (Zakat) + 30_000 (Sadaqah) + 25_000 (Zakat) + 60_000 (valued goods, no subtype) = 125_000
    expect(donRow.totalAmount).toBe(125_000);
    expect(donRow.subtypes.find((s) => s.name === 'Zakat')?.amount).toBe(75_000);
    expect(donRow.subtypes.find((s) => s.name === 'Sadaqah')?.amount).toBe(-10_000);

    const gainRow = headData.incomeHeads.find((h) => h.code === 'GOODS_GAIN')!;
    expect(gainRow.totalAmount).toBe(5_000);

    // OFFICE_INCOME had +15_000 and -15_000 in Nov -> net 0 and hidden when hideReversed=true
    expect(headData.incomeHeads.find((h) => h.code === 'OFFICE_INCOME')).toBeUndefined();
    expect(headData.hiddenPairsCount).toBe(1);
  });

  it('3. Daily cash book handles hideReversed ON vs OFF, keeps cross-range reversal, marks transfer/loan/cash_move, and shows unvalued memo quantity', async () => {
    const deps = { db, client };

    const cbOn = await loadReportsWorkspace(adminCtxA, deps, { report: 'cashbook', range: 'month', hideReversed: true }, NOW);
    expect(cbOn.ok).toBe(true);
    if (!cbOn.ok || cbOn.data.payload.kind !== 'cashbook') throw new Error('expected cashbook');
    const onData = cbOn.data.payload.data;

    expect(onData.summary.totalIncome).toBe(130_000);
    expect(onData.summary.totalExpense).toBe(20_000);
    expect(onData.summary.hiddenPairsCount).toBe(1);

    // Cross-range Oct->Nov reversal MUST remain visible even when hideReversed=true
    expect(onData.entries.some((e) => e.type === 'reversal' && e.amount === 40_000)).toBe(true);

    // Transfer shown at transfer amount (10_000, not 20_000) and marked non-income/expense
    const xferRow = onData.entries.find((e) => e.type === 'transfer')!;
    expect(xferRow.amount).toBe(10_000);
    expect(xferRow.countsInIncomeExpense).toBe(false);

    // Loan & cash_move marked non-income/expense
    const loanRow = onData.entries.find((e) => e.type === 'loan_receive')!;
    expect(loanRow.countsInIncomeExpense).toBe(false);
    const cmRow = onData.entries.find((e) => e.type === 'cash_move')!;
    expect(cmRow.countsInIncomeExpense).toBe(false);

    // Unvalued 0-line goods_receipt memo shows quantity & unit
    const memoRow = onData.entries.find((e) => e.isUnvaluedMemo)!;
    expect(memoRow.amount).toBe(0);
    expect(memoRow.goodsDescription).toBe('Waqf Land Plot');
    expect(memoRow.goodsQuantityMilli).toBe(2_000);
    expect(memoRow.goodsUnitName).toBe('Kilogram');
    expect(memoRow.countsInIncomeExpense).toBe(false);

    // hideReversed = false shows the 2 extra paired entries
    const cbOff = await loadReportsWorkspace(adminCtxA, deps, { report: 'cashbook', range: 'month', hideReversed: false }, NOW);
    expect(cbOff.ok).toBe(true);
    if (!cbOff.ok || cbOff.data.payload.kind !== 'cashbook') throw new Error('expected cashbook');
    expect(cbOff.data.payload.data.entries.length).toBe(onData.entries.length + 2);
    expect(cbOff.data.payload.data.summary.totalIncome).toBe(130_000);
  });

  it('4. Collector report breaks down by user & payment method (incl. valued goods & unvalued memos) and nets reversals', async () => {
    const deps = { db, client };

    const res = await loadReportsWorkspace(adminCtxA, deps, { report: 'collector', range: 'month' }, NOW);
    expect(res.ok).toBe(true);
    if (!res.ok || res.data.payload.kind !== 'collector') throw new Error('expected collector');
    const data = res.data.payload.data;

    // Collector 1: 30_000 cash + 60_000 valued goods = 90_000, + 1 unvalued memo
    const col1 = data.collectors.find((c) => c.userId === collector1CtxA.user.id)!;
    expect(col1.cashIncomeAmount).toBe(30_000);
    expect(col1.valuedGoodsAmount).toBe(60_000);
    expect(col1.totalAmount).toBe(90_000);
    expect(col1.unvaluedGoodsCount).toBe(1);

    // Cashier A: 50_000 bKash + 15_000 - 15_000 (pair) = 50_000
    const csh = data.collectors.find((c) => c.userId === cashierCtxA.user.id)!;
    expect(csh.totalAmount).toBe(50_000);
    expect(csh.byPaymentMethod.find((pm) => pm.paymentMethodType === 'bkash')?.amount).toBe(50_000);

    // Admin A: -40_000 reversal of Oct Admin entry -> -40_000
    const adm = data.collectors.find((c) => c.userId === adminCtxA.user.id)!;
    expect(adm.totalAmount).toBe(-40_000);

    // Grand total: 90_000 (col1) + 25_000 (col2) + 50_000 (cashier) - 40_000 (admin Oct rev) = 125_000
    // Notice 125_000 + 5_000 (goods sale gain, not collector receipt) = 130_000 total income!
    expect(data.totals.totalAmount).toBe(125_000);
  });

  it('5. Pledge matrix returns 12-month cells with paid/partial/unpaid/waived/none and due/paid/arrears totals', async () => {
    const deps = { db, client };

    const res = await loadReportsWorkspace(adminCtxA, deps, { report: 'pledge', year: 2026, locale: 'en' }, NOW);
    expect(res.ok).toBe(true);
    if (!res.ok || res.data.payload.kind !== 'pledge') throw new Error('expected pledge');
    const data = res.data.payload.data;

    expect(data.year).toBe(2026);
    expect(data.monthLabels).toHaveLength(12);
    const pl = data.pledges.find((p) => p.pledgeId === 'plg-rep-a')!;
    expect(pl.cells).toHaveLength(12);

    const statusOf = (ym: string) => pl.cells.find((c) => c.period === ym)?.status;
    expect(statusOf('2026-07')).toBe('none'); // before startPeriod
    expect(statusOf('2026-08')).toBe('waived'); // waived row
    expect(statusOf('2026-09')).toBe('paid');
    expect(statusOf('2026-10')).toBe('partial');
    expect(statusOf('2026-11')).toBe('unpaid');
    expect(statusOf('2026-12')).toBe('none'); // future month

    // 3 active periods (Sep, Oct, Nov) * 10_000 = 30_000 due; paid = 10_000 + 4_000 = 14_000; arrears = 16_000
    expect(pl.yearDueAmount).toBe(30_000);
    expect(pl.yearPaidAmount).toBe(14_000);
    expect(pl.yearArrearsAmount).toBe(16_000);
    expect(pl.yearArrearsCount).toBe(2);

    const pinned = await loadReportsWorkspace(
      adminCtxA, deps, { report: 'pledge', year: 2026, locale: 'en' }, DHAKA_DEC_1,
      { pledgeAsOf: res.data.today },
    );
    if (!pinned.ok || pinned.data.payload.kind !== 'pledge') throw new Error('Expected pinned pledge report');
    expect(pinned.data.today).toBe(res.data.today);
    expect(pinned.data.payload.data).toEqual(data);

    const invalid = await loadReportsWorkspace(adminCtxA, deps, { report: 'pledge' }, NOW, { pledgeAsOf: '2026-12-31' });
    expect(invalid).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    const forbidden = await loadReportsWorkspace(
      collector1CtxA, deps, { report: 'pledge' }, DHAKA_DEC_1, { pledgeAsOf: res.data.today },
    );
    expect(forbidden).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  });

  it('6. Goods register lists valued and unvalued memo items, quantities, book values, and disposals in range', async () => {
    const deps = { db, client };

    const res = await loadReportsWorkspace(adminCtxA, deps, { report: 'goods', range: 'month' }, NOW);
    expect(res.ok).toBe(true);
    if (!res.ok || res.data.payload.kind !== 'goods') throw new Error('expected goods');
    const data = res.data.payload.data;

    expect(data.summary.totalItemsCount).toBe(2);
    expect(data.summary.valuedItemsCount).toBe(1);
    expect(data.summary.unvaluedMemoCount).toBe(1);
    expect(data.summary.totalEstimatedValue).toBe(60_000);
    expect(data.summary.totalRemainingBookValue).toBe(30_000);
    expect(data.summary.totalDisposalsBookValueOut).toBe(30_000);
    expect(data.summary.totalSaleProceeds).toBe(35_000);

    const rice = data.items.find((i) => i.description === 'Rice')!;
    expect(rice.isValued).toBe(true);
    expect(rice.quantityMilli).toBe(10_000);
    expect(rice.remainingMilli).toBe(5_000);
    expect(rice.status).toBe('partially_disposed');
    expect(rice.movementsInRange).toHaveLength(1);

    const waqf = data.items.find((i) => i.description === 'Waqf Land Plot')!;
    expect(waqf.isValued).toBe(false);
    expect(waqf.estimatedValue).toBeNull();
    expect(waqf.remainingBookValue).toBe(0);
  });

  it('7. Transfer register lists posted & pending transfers with approvalMode and Tamleek indicator', async () => {
    const deps = { db, client };

    const res = await loadReportsWorkspace(adminCtxA, deps, { report: 'transfer', range: 'month' }, NOW);
    expect(res.ok).toBe(true);
    if (!res.ok || res.data.payload.kind !== 'transfer') throw new Error('expected transfer');
    const data = res.data.payload.data;

    expect(data.summary.totalCount).toBe(2);
    expect(data.summary.postedCount).toBe(1);
    expect(data.summary.pendingCount).toBe(1);
    expect(data.summary.postedAmount).toBe(10_000);
    expect(data.summary.pendingAmount).toBe(5_000);

    const pend = data.transfers.find((t) => t.status === 'pending_approval')!;
    expect(pend.hasTamleekNote).toBe(true);
    expect(pend.fromFundRestricted).toBe(true);
    const posted = data.transfers.find((t) => t.status === 'posted')!;
    expect(posted.approvalMode).toBe('direct');
    expect(posted.hasTamleekNote).toBe(false);
  });

  it('enforces Asia/Dhaka date boundaries across today, month, year, custom, and invalid custom ranges', async () => {
    const deps = { db, client };

    // Year 2026 includes 2026-10 (40_000) + Nov (130_000) = 170_000, excludes 2025-12-15 (20_000)!
    const yearRes = await loadReportsWorkspace(adminCtxA, deps, { report: 'head', range: 'year' }, NOW);
    expect(yearRes.ok).toBe(true);
    if (!yearRes.ok || yearRes.data.payload.kind !== 'head') throw new Error('expected head');
    expect(yearRes.data.filters.dateFrom).toBe('2026-01-01');
    expect(yearRes.data.filters.dateTo).toBe('2026-12-31');
    expect(yearRes.data.payload.data.totalIncome).toBe(170_000);

    // Custom range covering 2025-12-01..2025-12-31 sees ONLY the 20_000 prior-year income
    const custom2025 = await loadReportsWorkspace(
      adminCtxA,
      deps,
      { report: 'head', range: 'custom', dateFrom: '2025-12-01', dateTo: '2025-12-31' },
      NOW,
    );
    expect(custom2025.ok).toBe(true);
    if (!custom2025.ok || custom2025.data.payload.kind !== 'head') throw new Error('expected head');
    expect(custom2025.data.payload.data.totalIncome).toBe(20_000);

    // Today (2026-11-27 in Dhaka at 2026-11-26T20:00Z): excludes 2026-11-10 (50_000) and 2026-11-05 (-40_000)
    const todayRes = await loadReportsWorkspace(adminCtxA, deps, { report: 'head', range: 'today' }, NOW);
    expect(todayRes.ok).toBe(true);
    if (!todayRes.ok || todayRes.data.payload.kind !== 'head') throw new Error('expected head');
    expect(todayRes.data.filters.dateFrom).toBe('2026-11-27');
    expect(todayRes.data.payload.data.totalIncome).toBe(120_000); // 30_000 + 25_000 + 60_000 + 5_000

    // Dhaka month rollover at 2026-11-30T18:30Z -> 2026-12-01
    const decRes = await loadReportsWorkspace(adminCtxA, deps, { report: 'head', range: 'month' }, DHAKA_DEC_1);
    expect(decRes.ok).toBe(true);
    if (!decRes.ok || decRes.data.payload.kind !== 'head') throw new Error('expected head');
    expect(decRes.data.filters.dateFrom).toBe('2026-12-01');
    expect(decRes.data.filters.dateTo).toBe('2026-12-31');
    expect(decRes.data.payload.data.totalIncome).toBe(0);

    // Invalid custom range (from > to) -> INVALID_INPUT
    const badRange = await loadReportsWorkspace(
      adminCtxA,
      deps,
      { report: 'head', range: 'custom', dateFrom: '2026-11-20', dateTo: '2026-11-10' },
      NOW,
    );
    expect(badRange.ok).toBe(false);
    if (!badRange.ok) expect(badRange.code).toBe('INVALID_INPUT');
  });

  it('enforces RBAC: Cashier accesses all 7; Collector is FORBIDDEN on fund/head/pledge/goods/transfer and SQL-scoped to own entries on collector/cashbook', async () => {
    const deps = { db, client };

    // Cashier can access all 7 reports
    for (const kind of REPORT_KINDS) {
      const res = await loadReportsWorkspace(cashierCtxA, deps, { report: kind, range: 'month' }, NOW);
      expect(res.ok, `cashier should access ${kind}`).toBe(true);
    }

    // Collector gets FORBIDDEN on fund, head, pledge, goods, transfer
    for (const restricted of ['fund', 'head', 'pledge', 'goods', 'transfer'] as const) {
      const res = await loadReportsWorkspace(collector1CtxA, deps, { report: restricted, range: 'month' }, NOW);
      expect(res.ok, `collector must be denied ${restricted}`).toBe(false);
      if (!res.ok) expect(res.code).toBe('FORBIDDEN');
    }

    // Collector default workspace opens 'collector' with only ['collector', 'cashbook'] allowed
    const colDefault = await loadReportsWorkspace(collector1CtxA, deps, { range: 'month' }, NOW);
    expect(colDefault.ok).toBe(true);
    if (!colDefault.ok || colDefault.data.payload.kind !== 'collector') throw new Error('expected collector');
    expect(colDefault.data.allowedReports).toEqual(['collector', 'cashbook']);
    expect(colDefault.data.payload.data.collectors).toHaveLength(1);
    expect(colDefault.data.payload.data.collectors[0]!.userId).toBe(collector1CtxA.user.id);
    expect(colDefault.data.payload.data.totals.totalAmount).toBe(90_000); // NOT collector2's 25_000 or cashier's 50_000

    // Collector cashbook ONLY shows collector1's own 3 entries (cash 30_000, valued rice 60_000, unvalued memo 0)
    const colCb = await loadReportsWorkspace(collector1CtxA, deps, { report: 'cashbook', range: 'month' }, NOW);
    expect(colCb.ok).toBe(true);
    if (!colCb.ok || colCb.data.payload.kind !== 'cashbook') throw new Error('expected cashbook');
    expect(colCb.data.payload.data.entries).toHaveLength(3);
    expect(colCb.data.payload.data.summary.totalIncome).toBe(90_000);
    expect(colCb.data.payload.data.summary.totalExpense).toBe(0);
  });

  it('enforces strict cross-tenant isolation across ALL 7 reports and rejects foreign fundId', async () => {
    const deps = { db, client };

    // 1. Foreign fundId passed to Tenant A -> NOT_FOUND
    const foreignFund = await loadReportsWorkspace(adminCtxA, deps, { report: 'fund', fundId: gfB }, NOW);
    expect(foreignFund.ok).toBe(false);
    if (!foreignFund.ok) expect(foreignFund.code).toBe('NOT_FOUND');

    // 2. Tenant B queries all 7 reports and NEVER sees Tenant A data (and vice versa)
    const bFund = await loadReportsWorkspace(adminCtxB, deps, { report: 'fund', range: 'month' }, NOW);
    expect(bFund.ok).toBe(true);
    if (!bFund.ok || bFund.data.payload.kind !== 'fund') throw new Error('bFund');
    expect(bFund.data.payload.data.totals.rangeIncome).toBe(777_700 + 99_900);
    expect(bFund.data.payload.data.totals.rangeExpense).toBe(88_800);
    expect(bFund.data.payload.data.totals.transfersIn).toBe(22_200);

    const bHead = await loadReportsWorkspace(adminCtxB, deps, { report: 'head', range: 'month' }, NOW);
    expect(bHead.ok).toBe(true);
    if (!bHead.ok || bHead.data.payload.kind !== 'head') throw new Error('bHead');
    expect(bHead.data.payload.data.totalIncome).toBe(777_700 + 99_900);
    expect(bHead.data.payload.data.totalExpense).toBe(88_800);

    const bCb = await loadReportsWorkspace(adminCtxB, deps, { report: 'cashbook', range: 'month' }, NOW);
    expect(bCb.ok).toBe(true);
    if (!bCb.ok || bCb.data.payload.kind !== 'cashbook') throw new Error('bCb');
    expect(bCb.data.payload.data.entries.every((e) => e.creatorName === 'Admin B')).toBe(true);
    expect(bCb.data.payload.data.entries.some((e) => e.goodsDescription === 'Rice')).toBe(false);

    const bCol = await loadReportsWorkspace(adminCtxB, deps, { report: 'collector', range: 'month' }, NOW);
    expect(bCol.ok).toBe(true);
    if (!bCol.ok || bCol.data.payload.kind !== 'collector') throw new Error('bCol');
    expect(bCol.data.payload.data.collectors).toHaveLength(1);
    expect(bCol.data.payload.data.collectors[0]!.userId).toBe(adminCtxB.user.id);

    const bPledge = await loadReportsWorkspace(adminCtxB, deps, { report: 'pledge', year: 2026 }, NOW);
    expect(bPledge.ok).toBe(true);
    if (!bPledge.ok || bPledge.data.payload.kind !== 'pledge') throw new Error('bPledge');
    expect(bPledge.data.payload.data.pledges).toHaveLength(1);
    expect(bPledge.data.payload.data.pledges[0]!.donorName).toBe('Tenant B Secret Donor');

    const bGoods = await loadReportsWorkspace(adminCtxB, deps, { report: 'goods', range: 'month' }, NOW);
    expect(bGoods.ok).toBe(true);
    if (!bGoods.ok || bGoods.data.payload.kind !== 'goods') throw new Error('bGoods');
    expect(bGoods.data.payload.data.items).toHaveLength(1);
    expect(bGoods.data.payload.data.items[0]!.description).toBe('Tenant B Secret Goods');

    const bXfer = await loadReportsWorkspace(adminCtxB, deps, { report: 'transfer', range: 'month' }, NOW);
    expect(bXfer.ok).toBe(true);
    if (!bXfer.ok || bXfer.data.payload.kind !== 'transfer') throw new Error('bXfer');
    expect(bXfer.data.payload.data.transfers).toHaveLength(1);
    expect(bXfer.data.payload.data.transfers[0]!.reason).toBe('Tenant B Transfer');
  });
});

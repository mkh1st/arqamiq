/**
 * Loans integration suite against a real migrated SQLite file with all triggers applied.
 * Covers: borrow (receiveLoan), part/full repay (repayLoan), lend (giveLoan), part/full collect (collectLoan),
 * LOAN_OVERREPAID, LOAN_OVERCOLLECTED, I6 NEGATIVE_BALANCE, idempotent replay & conflicts,
 * reversals (restoring repaidAmount & status, blocking openEntryId reversal when repaidAmount > 0),
 * receipts on receive & collect, getDashboardData income/expense = 0, due-date queries,
 * RBAC/date/period/inactive guards, and cross-tenant isolation.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { createUploadPresign } from '@/server/uploads/service';
import { getDashboardData } from '@/server/reports/dashboard';
import {
  collectLoan,
  getLoanDetail,
  getUpcomingDueLoans,
  giveLoan,
  listLoansWorkspace,
  receiveLoan,
  repayLoan,
} from './loan';
import { postEntry, type LedgerDeps } from './post';
import { getPublicReceiptByToken, getTenantReceiptById } from './receipts';
import { reverseEntry } from './reverse';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let seq = 0;

// 2026-11-26 14:00 Asia/Dhaka (= 08:00 UTC)
const NOW = new Date('2026-11-26T08:00:00Z');
const TODAY = '2026-11-26';
const key = (p = 'loan') => `${p}-${++seq}-${Math.random().toString(36).slice(2, 10)}`;
const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) =>
  (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

interface TenantFixture {
  tenantId: string;
  slug: string;
  gfId: string;
  mfId: string;
  cashId: string;
  bankId: string;
  donHeadId: string;
  partyPersonId: string;
  partyBankId: string;
  inactivePartyId: string;
  adminUser: CtxUser;
  cashierUser: CtxUser;
  collectorUser: CtxUser;
  adminCtx: Ctx;
  cashierCtx: Ctx;
  collectorCtx: Ctx;
}

let tA: TenantFixture;
let tB: TenantFixture;

async function createUser(id: string): Promise<CtxUser> {
  const ts = Date.now();
  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
    [id, `User ${id}`, `${id}@example.com`, ts, ts],
  );
  return { id, name: `User ${id}`, mobile: null, email: `${id}@example.com`, locale: 'bn' };
}

async function setupTenant(tag: string): Promise<TenantFixture> {
  const ts = Date.now();
  const tenantId = `ten-l-${tag}`;
  const slug = `loans-${tag}`;
  const adminUser = await createUser(`ul-${tag}-adm`);
  const cashierUser = await createUser(`ul-${tag}-cash`);
  const collectorUser = await createUser(`ul-${tag}-coll`);

  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,receipt_prefix,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [tenantId, slug, `Madrasa ${tag}`, '+8801700000000', 'Dhaka', tag.toUpperCase(), 'active', adminUser.id, ts, ts],
  );
  await seedTenant(db, tenantId);

  const mCollId = `ml-${tag}-coll`;
  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      `ml-${tag}-adm`, tenantId, adminUser.id, 'inst_admin', 'active', ts, ts,
      `ml-${tag}-cash`, tenantId, cashierUser.id, 'cashier', 'active', ts, ts,
      mCollId, tenantId, collectorUser.id, 'collector', 'active', ts, ts,
    ],
  );

  const fRows = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  const hRows = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
  const [cash] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);
  const bankId = `pm-bank-${tag}`;
  await exec(
    "INSERT INTO payment_methods (id,tenant_id,type,label,is_active,created_at) VALUES (?,?,'bank','Islami Bank',1,?)",
    [bankId, tenantId, ts],
  );

  const donHeadId = String(hRows.find((h) => h.code === 'DONATION')!.id);
  await exec('INSERT INTO member_head_scopes (tenant_id,membership_id,head_id) VALUES (?,?,?)', [
    tenantId,
    mCollId,
    donHeadId,
  ]);

  const partyPersonId = `party-p-${tag}`;
  const partyBankId = `party-b-${tag}`;
  const inactivePartyId = `party-off-${tag}`;
  await exec(
    'INSERT INTO parties (id,tenant_id,type,name,name_bn,mobile,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?,1,?,?),(?,?,?,?,?,?,1,?,?),(?,?,?,?,?,?,0,?,?)',
    [
      partyPersonId, tenantId, 'person', `Haji Rahim ${tag}`, `হাজী রহিম ${tag}`, '+8801711000111', ts, ts,
      partyBankId, tenantId, 'bank', `Sonali Bank ${tag}`, `সোনালী ব্যাংক ${tag}`, null, ts, ts,
      inactivePartyId, tenantId, 'org', `Inactive Org ${tag}`, null, null, ts, ts,
    ],
  );

  return {
    tenantId,
    slug,
    gfId: String(fRows.find((f) => f.code === 'GF')!.id),
    mfId: String(fRows.find((f) => f.code === 'MF')!.id),
    cashId: String(cash!.id),
    bankId,
    donHeadId,
    partyPersonId,
    partyBankId,
    inactivePartyId,
    adminUser,
    cashierUser,
    collectorUser,
    adminCtx: (await resolveCtx(db, adminUser, slug))!,
    cashierCtx: (await resolveCtx(db, cashierUser, slug))!,
    collectorCtx: (await resolveCtx(db, collectorUser, slug))!,
  };
}

const deps = (): LedgerDeps => ({ db, client });

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-loans-'));
  client = createClient({ url: `file:${path.join(dir, 'loans.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  tA = await setupTenant('a');
  tB = await setupTenant('b');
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

describe('Loans: borrow, repay, lend, collect, receipts, reversals & isolation', () => {
  it('borrows a loan, generates receipt with partyName, posts balanced lines, and leaves dashboard income/expense at 0', async () => {
    const res = await receiveLoan(
      tA.cashierCtx,
      deps(),
      {
        fundId: tA.gfId,
        partyId: tA.partyPersonId,
        paymentMethodId: tA.cashId,
        principal: 100_000, // ৳1,000
        dueOn: '2026-12-10',
        note: 'Qard Hasanah',
        idempotencyKey: key('rcv'),
      },
      { now: NOW },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.replay).toBe(false);
    expect(res.data.loan.direction).toBe('borrow');
    expect(res.data.loan.principal).toBe(100_000);
    expect(res.data.loan.repaidAmount).toBe(0);
    expect(res.data.loan.status).toBe('open');
    expect(res.data.entry.type).toBe('loan_receive');
    expect(res.data.receipt).not.toBeNull();

    // Ledger accounts check: GF Cash = +100_000, GF liability_loan:<partyPersonId> = -100_000
    const accRows = await rows(
      'SELECT type, party_id, key, balance FROM ledger_accounts WHERE tenant_id = ? AND fund_id = ?',
      [tA.tenantId, tA.gfId],
    );
    const cashAcc = accRows.find((r) => r.type === 'asset_cash');
    const liabAcc = accRows.find((r) => r.type === 'liability_loan' && r.party_id === tA.partyPersonId);
    expect(Number(cashAcc?.balance)).toBe(100_000);
    expect(Number(liabAcc?.balance)).toBe(-100_000);
    expect(liabAcc?.key).toBe(`${tA.gfId}:liability_loan:${tA.partyPersonId}`);

    // Receipt renders with partyName & zero internal ULIDs in public DTO
    const pubReceipt = await getPublicReceiptByToken(db, res.data.receipt!.shareToken);
    expect(pubReceipt).toMatchObject({
      type: 'loan_receive',
      amount: 100_000,
      partyName: 'Haji Rahim a',
      partyNameBn: 'হাজী রহিম a',
      paymentMethodLabel: 'Cash Box',
    });
    expect(JSON.stringify(pubReceipt)).not.toContain(tA.partyPersonId);

    const staffReceipt = await getTenantReceiptById(tA.cashierCtx, deps(), res.data.receipt!.id, NOW);
    expect(staffReceipt?.partyName).toBe('Haji Rahim a');

    // Audit row written in same tx
    const audits = await rows(
      "SELECT action, entity_type, entity_id FROM audit_logs WHERE tenant_id = ? AND entity_id = ?",
      [tA.tenantId, res.data.loan.id],
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]?.action).toBe('loan.receive');

    // Dashboard monthIncome and monthExpense MUST remain 0
    const dash = await getDashboardData(tA.adminCtx, deps(), NOW);
    expect(dash.monthIncome).toBe(0);
    expect(dash.monthExpense).toBe(0);
    expect(dash.totalLiquid).toBe(100_000);
  });

  it('supports part repayments, blocks over-repay (LOAN_OVERREPAID) & I6 overspend, settles, and handles idempotent replay', async () => {
    const open = await receiveLoan(
      tA.adminCtx,
      deps(),
      {
        fundId: tA.gfId,
        partyId: tA.partyBankId,
        paymentMethodId: tA.bankId,
        principal: 50_000,
        idempotencyKey: key('rcv-bank'),
      },
      { now: NOW },
    );
    expect(open.ok).toBe(true);
    if (!open.ok) return;
    const loanId = open.data.loan.id;

    // Cannot reverse opening entry once a repayment exists — first do part repay 20_000
    const part1 = await repayLoan(
      tA.cashierCtx,
      deps(),
      {
        loanId,
        paymentMethodId: tA.bankId,
        amount: 20_000,
        memo: 'Installment 1',
        idempotencyKey: key('rep1'),
      },
      { now: NOW },
    );
    expect(part1.ok).toBe(true);
    if (!part1.ok) return;
    expect(part1.data.loan.repaidAmount).toBe(20_000);
    expect(part1.data.loan.status).toBe('open');
    expect(part1.data.receipt).toBeNull();

    // Trying to reverse openEntryId when repaidAmount > 0 -> BAD_REVERSAL
    const revOpen = await reverseEntry(
      tA.adminCtx,
      deps(),
      { entryId: open.data.entry.id, reason: 'Try reverse with payment', idempotencyKey: key('rev-open') },
      { now: NOW },
    );
    expect(revOpen).toEqual({ ok: false, code: 'BAD_REVERSAL' });

    // Over-repay (40_000 > remaining 30_000) -> LOAN_OVERREPAID
    const over = await repayLoan(
      tA.cashierCtx,
      deps(),
      { loanId, paymentMethodId: tA.bankId, amount: 40_000, idempotencyKey: key('rep-over') },
      { now: NOW },
    );
    expect(over).toEqual({ ok: false, code: 'LOAN_OVERREPAID' });

    // I6 liquid guard: try repaying 30_000 from MF cash (MF has 0 balance!) ->Wait: repay uses loan.fundId (GF),
    // so test I6 on GF cash vs bank: GF bank currently has 50_000 - 20_000 = 30_000, GF cash has 100_000.
    // Spend 25_000 from GF bank via giveLoan so GF bank only has 5_000 left, then repay 30_000 -> NEGATIVE_BALANCE!
    const lendFromBank = await giveLoan(
      tA.cashierCtx,
      deps(),
      {
        fundId: tA.gfId,
        partyId: tA.partyPersonId,
        paymentMethodId: tA.bankId,
        principal: 25_000,
        idempotencyKey: key('lend-bank'),
      },
      { now: NOW },
    );
    expect(lendFromBank.ok).toBe(true);
    const i6Fail = await repayLoan(
      tA.cashierCtx,
      deps(),
      { loanId, paymentMethodId: tA.bankId, amount: 30_000, idempotencyKey: key('rep-i6') },
      { now: NOW },
    );
    expect(i6Fail).toEqual({ ok: false, code: 'NEGATIVE_BALANCE' });

    // Settle remaining 30_000 via GF cash (has 100_000)
    const settleKey = key('rep-settle');
    const settle = await repayLoan(
      tA.cashierCtx,
      deps(),
      { loanId, paymentMethodId: tA.cashId, amount: 30_000, idempotencyKey: settleKey },
      { now: NOW },
    );
    expect(settle.ok).toBe(true);
    if (!settle.ok) return;
    expect(settle.data.loan.repaidAmount).toBe(50_000);
    expect(settle.data.loan.status).toBe('settled');

    // Idempotent replay of the settling payment must succeed with replay: true (not LOAN_OVERREPAID)
    const replay = await repayLoan(
      tA.cashierCtx,
      deps(),
      { loanId, paymentMethodId: tA.cashId, amount: 30_000, idempotencyKey: settleKey },
      { now: NOW },
    );
    expect(replay.ok).toBe(true);
    if (replay.ok) {
      expect(replay.data.replay).toBe(true);
      expect(replay.data.entry.id).toBe(settle.data.entry.id);
    }

    // Mismatched payload on same idempotencyKey -> IDEMPOTENCY_CONFLICT
    const conflict = await repayLoan(
      tA.cashierCtx,
      deps(),
      { loanId, paymentMethodId: tA.cashId, amount: 10_000, idempotencyKey: settleKey },
      { now: NOW },
    );
    expect(conflict).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });

    // Reversing the settling repayment restores repaidAmount = 20_000 and status = 'open'
    const revSettle = await reverseEntry(
      tA.cashierCtx,
      deps(),
      { entryId: settle.data.entry.id, reason: 'Bounced', idempotencyKey: key('rev-rep') },
      { now: NOW },
    );
    expect(revSettle.ok).toBe(true);

    const detail = await getLoanDetail(tA.cashierCtx, deps(), loanId, NOW);
    expect(detail).not.toBeNull();
    expect(detail!.loan.repaidAmount).toBe(20_000);
    expect(detail!.loan.status).toBe('open');
    expect(detail!.payments.some((p) => p.amount === -30_000)).toBe(true);
  });

  it('lends money (I6 guarded), collects in parts with receipt, blocks LOAN_OVERCOLLECTED, and reverses collection', async () => {
    // Trying to lend from MF (balance 0) -> NEGATIVE_BALANCE
    const mfOverspend = await giveLoan(
      tA.cashierCtx,
      deps(),
      {
        fundId: tA.mfId,
        partyId: tA.partyPersonId,
        paymentMethodId: tA.cashId,
        principal: 10_000,
        idempotencyKey: key('lend-mf'),
      },
      { now: NOW },
    );
    expect(mfOverspend).toEqual({ ok: false, code: 'NEGATIVE_BALANCE' });

    // Lend 40_000 from GF cash (currently 100_000 after reversal above) with overdue dueOn
    const giveKey = key('give-1');
    const gave = await giveLoan(
      tA.cashierCtx,
      deps(),
      {
        fundId: tA.gfId,
        partyId: tA.partyPersonId,
        paymentMethodId: tA.cashId,
        principal: 40_000,
        entryDate: '2026-11-24',
        dueOn: '2026-11-25',
        note: 'Staff medical advance',
        idempotencyKey: giveKey,
      },
      { now: NOW },
    );
    expect(gave.ok).toBe(true);
    if (!gave.ok) return;
    expect(gave.data.receipt).toBeNull();
    expect(gave.data.loan.direction).toBe('lend');
    expect(gave.data.loan.status).toBe('open');

    // Idempotent replay of giveLoan
    const gaveReplay = await giveLoan(
      tA.cashierCtx,
      deps(),
      {
        fundId: tA.gfId,
        partyId: tA.partyPersonId,
        paymentMethodId: tA.cashId,
        principal: 40_000,
        entryDate: '2026-11-24',
        dueOn: '2026-11-25',
        note: 'Staff medical advance',
        idempotencyKey: giveKey,
      },
      { now: NOW },
    );
    expect(gaveReplay.ok).toBe(true);
    if (gaveReplay.ok) expect(gaveReplay.data.replay).toBe(true);

    // Over-collect (50_000 > 40_000) -> LOAN_OVERCOLLECTED
    const overCol = await collectLoan(
      tA.cashierCtx,
      deps(),
      { loanId: gave.data.loan.id, paymentMethodId: tA.cashId, amount: 50_000, idempotencyKey: key('col-over') },
      { now: NOW },
    );
    expect(overCol).toEqual({ ok: false, code: 'LOAN_OVERCOLLECTED' });

    // Partial collection 15_000 -> generates receipt with partyName
    const col1Key = key('col-1');
    const col1 = await collectLoan(
      tA.cashierCtx,
      deps(),
      { loanId: gave.data.loan.id, paymentMethodId: tA.cashId, amount: 15_000, idempotencyKey: col1Key },
      { now: NOW },
    );
    expect(col1.ok).toBe(true);
    if (!col1.ok) return;
    expect(col1.data.loan.repaidAmount).toBe(15_000);
    expect(col1.data.loan.status).toBe('open');
    expect(col1.data.receipt).not.toBeNull();

    const colReceipt = await getPublicReceiptByToken(db, col1.data.receipt!.shareToken);
    expect(colReceipt).toMatchObject({
      type: 'loan_collect',
      amount: 15_000,
      partyName: 'Haji Rahim a',
      partyNameBn: 'হাজী রহিম a',
    });

    // Idempotent replay of collectLoan
    const col1Replay = await collectLoan(
      tA.cashierCtx,
      deps(),
      { loanId: gave.data.loan.id, paymentMethodId: tA.cashId, amount: 15_000, idempotencyKey: col1Key },
      { now: NOW },
    );
    expect(col1Replay.ok).toBe(true);
    if (col1Replay.ok) expect(col1Replay.data.replay).toBe(true);

    // Full collection of remaining 25_000 -> settled
    const col2 = await collectLoan(
      tA.cashierCtx,
      deps(),
      { loanId: gave.data.loan.id, paymentMethodId: tA.cashId, amount: 25_000, idempotencyKey: key('col-2') },
      { now: NOW },
    );
    expect(col2.ok).toBe(true);
    if (!col2.ok) return;
    expect(col2.data.loan.repaidAmount).toBe(40_000);
    expect(col2.data.loan.status).toBe('settled');

    // Reversing col2 restores open status and voids col2 receipt
    const revCol2 = await reverseEntry(
      tA.cashierCtx,
      deps(),
      { entryId: col2.data.entry.id, reason: 'Wrong amount', idempotencyKey: key('rev-col2') },
      { now: NOW },
    );
    expect(revCol2.ok).toBe(true);
    if (revCol2.ok) expect(revCol2.data.voidedReceipt?.voidedByEntryId).toBe(revCol2.data.entry.id);

    const detail = await getLoanDetail(tA.cashierCtx, deps(), gave.data.loan.id, NOW);
    expect(detail?.loan.status).toBe('open');
    expect(detail?.loan.repaidAmount).toBe(15_000);

    // Due-date widget query includes the overdue open loan and excludes settled/reversed ones
    const due = await getUpcomingDueLoans(tA.cashierCtx, deps(), NOW);
    const overdueRow = due.find((d) => d.id === gave.data.loan.id);
    expect(overdueRow).toMatchObject({
      isOverdue: true,
      remainingAmount: 25_000,
    });

    // Dashboard monthIncome & monthExpense STILL 0
    const dash = await getDashboardData(tA.adminCtx, deps(), NOW);
    expect(dash.monthIncome).toBe(0);
    expect(dash.monthExpense).toBe(0);
  });

  it('reverses an unrepaid loan_receive cleanly and hides it from due loans & party totals', async () => {
    const res = await receiveLoan(
      tA.adminCtx,
      deps(),
      {
        fundId: tA.gfId,
        partyId: tA.partyPersonId,
        paymentMethodId: tA.cashId,
        principal: 10_000,
        dueOn: '2026-11-26',
        idempotencyKey: key('rcv-rev'),
      },
      { now: NOW },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const rev = await reverseEntry(
      tA.adminCtx,
      deps(),
      { entryId: res.data.entry.id, reason: 'Duplicate', idempotencyKey: key('rev-open-ok') },
      { now: NOW },
    );
    expect(rev.ok).toBe(true);

    // Repaying a voided loan is rejected
    const repayVoided = await repayLoan(
      tA.adminCtx,
      deps(),
      { loanId: res.data.loan.id, paymentMethodId: tA.cashId, amount: 5_000, idempotencyKey: key('rep-voided') },
      { now: NOW },
    );
    expect(repayVoided).toEqual({ ok: false, code: 'LOAN_VOIDED' });

    const due = await getUpcomingDueLoans(tA.adminCtx, deps(), NOW);
    expect(due.some((d) => d.id === res.data.loan.id)).toBe(false);
  });

  it('enforces RBAC, active master data, Dhaka date/period locks, direction checks, and cross-tenant isolation', async () => {
    // Collector cannot borrow/lend or view workspace
    const colBorrow = await receiveLoan(
      tA.collectorCtx,
      deps(),
      {
        fundId: tA.gfId,
        partyId: tA.partyPersonId,
        paymentMethodId: tA.cashId,
        principal: 5_000,
        idempotencyKey: key('col-forb'),
      },
      { now: NOW },
    );
    expect(colBorrow).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(await getUpcomingDueLoans(tA.collectorCtx, deps(), NOW)).toEqual([]);

    // Inactive party -> PARTY_INACTIVE
    const inactParty = await receiveLoan(
      tA.cashierCtx,
      deps(),
      {
        fundId: tA.gfId,
        partyId: tA.inactivePartyId,
        paymentMethodId: tA.cashId,
        principal: 5_000,
        idempotencyKey: key('inact-p'),
      },
      { now: NOW },
    );
    expect(inactParty).toEqual({ ok: false, code: 'PARTY_INACTIVE' });

    // Future date & backdate exceeded
    expect(
      await receiveLoan(
        tA.cashierCtx,
        deps(),
        {
          fundId: tA.gfId,
          partyId: tA.partyPersonId,
          paymentMethodId: tA.cashId,
          principal: 5_000,
          entryDate: '2026-11-27',
          idempotencyKey: key('fut'),
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'FUTURE_DATE' });

    expect(
      await receiveLoan(
        tA.cashierCtx,
        deps(),
        {
          fundId: tA.gfId,
          partyId: tA.partyPersonId,
          paymentMethodId: tA.cashId,
          principal: 5_000,
          entryDate: '2026-11-01',
          idempotencyKey: key('back'),
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'BACKDATE_EXCEEDED' });

    // Cross-tenant isolation: Tenant B cannot use Tenant A's fund/party/loan
    const crossOpen = await receiveLoan(
      tB.adminCtx,
      deps(),
      {
        fundId: tA.gfId,
        partyId: tB.partyPersonId,
        paymentMethodId: tB.cashId,
        principal: 5_000,
        idempotencyKey: key('x-open'),
      },
      { now: NOW },
    );
    expect(crossOpen).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Tenant A workspace loan cannot be read or repaid by Tenant B
    const wsA = await listLoansWorkspace(tA.cashierCtx, deps(), NOW);
    expect(wsA.loans.length).toBeGreaterThan(0);
    const loanAId = wsA.loans[0]!.id;

    expect(await getLoanDetail(tB.adminCtx, deps(), loanAId, NOW)).toBeNull();
    const crossRepay = await repayLoan(
      tB.adminCtx,
      deps(),
      { loanId: loanAId, paymentMethodId: tB.cashId, amount: 1_000, idempotencyKey: key('x-rep') },
      { now: NOW },
    );
    expect(crossRepay).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Direction mismatch: try collectLoan on a 'borrow' loan
    const borrowLoan = wsA.loans.find((l) => l.direction === 'borrow' && l.status === 'open' && !l.isReversed)!;
    const dirMismatch = await collectLoan(
      tA.cashierCtx,
      deps(),
      { loanId: borrowLoan.id, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('dir-mm') },
      { now: NOW },
    );
    expect(dirMismatch).toEqual({ ok: false, code: 'LOAN_DIRECTION_MISMATCH' });

    // Period lock blocks posting
    await exec("INSERT INTO period_locks (tenant_id, period, locked_by, locked_at) VALUES (?, '2026-11', ?, ?)", [
      tB.tenantId,
      tB.adminUser.id,
      Date.now(),
    ]);
    const lockedRes = await receiveLoan(
      tB.adminCtx,
      deps(),
      {
        fundId: tB.gfId,
        partyId: tB.partyPersonId,
        paymentMethodId: tB.cashId,
        principal: 5_000,
        entryDate: TODAY,
        idempotencyKey: key('locked'),
      },
      { now: NOW },
    );
    expect(lockedRes).toEqual({ ok: false, code: 'PERIOD_LOCKED' });
  });

  it('computes per-party outstanding summaries accurately across multiple loans', async () => {
    // Seed income in Tenant A so we verify postEntry + loans coexist cleanly
    const inc = await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 20_000,
        idempotencyKey: key('inc-check'),
      },
      { now: NOW },
    );
    expect(inc.ok).toBe(true);

    const ws = await listLoansWorkspace(tA.cashierCtx, deps(), NOW);
    const personSummary = ws.partySummaries.find((p) => p.partyId === tA.partyPersonId);
    expect(personSummary).toBeDefined();
    expect(personSummary!.borrowOutstanding).toBeGreaterThan(0);
    expect(personSummary!.lendOutstanding).toBeGreaterThan(0);

    // Dashboard monthIncome only counts the 20_000 donation, NOT any loans
    const dash = await getDashboardData(tA.adminCtx, deps(), NOW);
    expect(dash.monthIncome).toBe(20_000);
    expect(dash.monthExpense).toBe(0);
  });

  it('links loan opening and repayment documents to their respective ledger entries', async () => {
    const storage = {
      R2_ACCOUNT_ID: 'loan-fixture',
      R2_ACCESS_KEY_ID: 'fixture-access',
      R2_SECRET_ACCESS_KEY: 'fixture-secret',
      R2_BUCKET: 'fixture-loan-files',
    };
    const ctx = tA.cashierCtx;
    const mime = 'application/pdf';
    const sizeBytes = 250;
    for (const [name, value] of Object.entries(storage)) vi.stubEnv(name, value);
    const head = vi.fn(async () => new Response(null, {
      headers: { 'content-type': mime, 'content-length': String(sizeBytes) },
    }));
    vi.stubGlobal('fetch', head);

    async function attachment(entryKey: string) {
      const result = await createUploadPresign(ctx, storage, { entryKey, mime, sizeBytes }, NOW);
      if (!result.ok) throw new Error('Failed to presign loan attachment');
      return { r2Key: result.data.r2Key, mime, sizeBytes };
    }

    try {
      const openKey = key('loan-proof');
      const openDocument = await attachment(openKey);
      const opened = await receiveLoan(ctx, deps(), {
        fundId: tA.gfId, partyId: tA.partyPersonId, paymentMethodId: tA.cashId,
        principal: 10_000, idempotencyKey: openKey, attachments: [openDocument],
      }, { now: NOW });
      if (!opened.ok) throw new Error(opened.code);

      const settleKey = key('repay-proof');
      const settlementDocument = await attachment(settleKey);
      const settlement = {
        loanId: opened.data.loan.id, paymentMethodId: tA.cashId, amount: 5_000,
        idempotencyKey: settleKey, attachments: [settlementDocument],
      };
      const settled = await repayLoan(ctx, deps(), settlement, { now: NOW });
      if (!settled.ok) throw new Error(settled.code);

      for (const [entryId, document] of [
        [opened.data.entry.id, openDocument], [settled.data.entry.id, settlementDocument],
      ] as const) {
        expect(await rows('SELECT r2_key FROM attachments WHERE tenant_id = ? AND entity_type = ? AND entity_id = ?', [
          tA.tenantId, 'journal_entry', entryId,
        ])).toEqual([{ r2_key: document.r2Key }]);
      }
      expect(await repayLoan(ctx, deps(), settlement, { now: NOW })).toMatchObject({ ok: true, data: { replay: true } });
      expect(await repayLoan(ctx, deps(), { ...settlement, attachments: [] }, { now: NOW }))
        .toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });
      expect(head).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

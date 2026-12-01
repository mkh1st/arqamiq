/**
 * Pledges & FIFO allocation integration suite against a real migrated SQLite file with all triggers applied.
 * Covers: lazy period generation, FIFO allocation, partial -> paid DB trigger transitions, picked periodIds,
 * advance payment across future periods, overpayment beyond endPeriod -> extraDonationAmount (and receipt DTO),
 * dueAmount snapshot immunity on updatePledgeAmount, pause/resume/cancel waiving & ALLOC_PERIOD_WAIVED,
 * reverseEntry negative mirrored allocations restoring partial/unpaid, fund/head mismatch & head scope checks,
 * idempotency replay, 12-cell matrix query, tenant isolation, RBAC, and suspended read-only safety.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import {
  cancelPledge,
  createPledge,
  listPledgesData,
  pausePledge,
  recordPledgePayment,
  resumePledge,
  updatePledgeAmount,
} from './pledge';
import type { LedgerDeps } from './post';
import { getPublicReceiptByToken, getTenantReceiptById } from './receipts';
import { reverseEntry } from './reverse';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let seq = 0;

// 2026-11-24 12:00 Dhaka (= 06:00 UTC)
const NOW = new Date('2026-11-24T06:00:00Z');
const key = (p = 'plg') => `${p}-${++seq}-${Math.random().toString(36).slice(2, 10)}`;
const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) =>
  (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

interface TenantFixtures {
  tenantId: string;
  slug: string;
  gfId: string;
  mfId: string;
  cashId: string;
  donHeadId: string;
  zakatHeadId: string;
  expHeadId: string;
  donor1Id: string;
  donor2Id: string;
  inactiveDonorId: string;
  adminCtx: Ctx;
  cashierCtx: Ctx;
  collectorCtx: Ctx;
}

let tA: TenantFixtures;
let tB: TenantFixtures;

async function createUser(id: string): Promise<CtxUser> {
  const ts = Date.now();
  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,?,1,?,?)',
    [id, `User ${id}`, `${id}@example.com`, 0, ts, ts],
  );
  return { id, name: `User ${id}`, mobile: null, email: `${id}@example.com`, locale: 'bn' };
}

async function setupTenant(tag: string, prefix: string): Promise<TenantFixtures> {
  const ts = Date.now();
  const tenantId = `ten-plg-${tag}`;
  const slug = `plg-${tag}`;
  const adminUser = await createUser(`up-${tag}-admin`);
  const cashierUser = await createUser(`up-${tag}-cash`);
  const collectorUser = await createUser(`up-${tag}-coll`);

  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,receipt_prefix,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [tenantId, slug, `Madrasa ${tag}`, '+8801700000000', 'Dhaka', prefix, 'active', adminUser.id, ts, ts],
  );
  await seedTenant(db, tenantId);

  const mCollId = `memp-${tag}-coll`;
  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      `memp-${tag}-admin`, tenantId, adminUser.id, 'inst_admin', 'active', ts, ts,
      `memp-${tag}-cash`, tenantId, cashierUser.id, 'cashier', 'active', ts, ts,
      mCollId, tenantId, collectorUser.id, 'collector', 'active', ts, ts,
    ],
  );

  const funds = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  const heads = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
  const [cash] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);
  const byCode = (list: Record<string, unknown>[], code: string) => String(list.find((r) => r.code === code)!.id);

  const donHeadId = byCode(heads, 'DONATION');
  const expHeadId = byCode(heads, 'FOOD');
  const gfId = byCode(funds, 'GF');
  const mfId = byCode(funds, 'MF');

  // Create a fund-scoped income head allowed only in MF (to test head.scope === 'fund')
  const scopedHeadId = `hd-${tag}-mfonly`;
  await exec(
    'INSERT INTO heads (id,tenant_id,kind,code,name,name_bn,scope,is_system,is_active,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,1,99,?,?)',
    [scopedHeadId, tenantId, 'income', 'MF_SCOPED', 'Miskin Special', 'মিসকিন বিশেষ', 'fund', 0, ts, ts],
  );
  await exec('INSERT INTO head_funds (tenant_id, head_id, fund_id) VALUES (?,?,?)', [tenantId, scopedHeadId, mfId]);

  await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?)', [
    tenantId,
    mCollId,
    donHeadId,
  ]);

  const donor1Id = `don-${tag}-1`;
  const donor2Id = `don-${tag}-2`;
  const inactiveDonorId = `don-${tag}-inactive`;
  await exec(
    'INSERT INTO donors (id,tenant_id,donor_code,name,name_bn,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?,?),(?,?,?,?,?,1,?,?,?),(?,?,?,?,?,0,?,?,?)',
    [
      donor1Id, tenantId, `D-${tag}1`, 'Abdul Karim', 'আব্দুল করিম', adminUser.id, ts, ts,
      donor2Id, tenantId, `D-${tag}2`, 'Rahim Uddin', 'রহিম উদ্দিন', adminUser.id, ts, ts,
      inactiveDonorId, tenantId, `D-${tag}3`, 'Inactive Donor', null, adminUser.id, ts, ts,
    ],
  );

  return {
    tenantId,
    slug,
    gfId,
    mfId,
    cashId: String(cash!.id),
    donHeadId,
    zakatHeadId: scopedHeadId,
    expHeadId,
    donor1Id,
    donor2Id,
    inactiveDonorId,
    adminCtx: (await resolveCtx(db, adminUser, slug))!,
    cashierCtx: (await resolveCtx(db, cashierUser, slug))!,
    collectorCtx: (await resolveCtx(db, collectorUser, slug))!,
  };
}

const deps = (): LedgerDeps => ({ db, client });

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-pledge-'));
  client = createClient({ url: `file:${path.join(dir, 'plg.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  tA = await setupTenant('a', 'PA');
  tB = await setupTenant('b', 'PB');
}, 60_000);

afterAll(async () => {
  client.close();
  await new Promise((r) => setTimeout(r, 200));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* temp dir */
  }
});

describe('Pledges: creation, lazy periods, FIFO, partial/advance/overpayment & snapshot immunity', () => {
  it('creates off-ledger pledge (0 journal lines), lazily creates periods up to current period, and validates fund/head scope', async () => {
    // Rejects fund-scoped head (ZAKAT) on wrong fund (GF)
    const wrongFund = await createPledge(
      tA.adminCtx,
      deps(),
      {
        donorId: tA.donor1Id,
        fundId: tA.gfId,
        headId: tA.zakatHeadId,
        frequency: 'monthly',
        amount: 50_000,
        startPeriod: '2026-09',
      },
      { now: NOW },
    );
    expect(wrongFund).toEqual({ ok: false, code: 'HEAD_NOT_IN_FUND' });

    // Rejects expense head
    const wrongKind = await createPledge(
      tA.adminCtx,
      deps(),
      {
        donorId: tA.donor1Id,
        fundId: tA.gfId,
        headId: tA.expHeadId,
        frequency: 'monthly',
        amount: 50_000,
        startPeriod: '2026-09',
      },
      { now: NOW },
    );
    expect(wrongKind).toEqual({ ok: false, code: 'HEAD_KIND_MISMATCH' });

    // Rejects inactive donor
    const inactiveDonor = await createPledge(
      tA.adminCtx,
      deps(),
      {
        donorId: tA.inactiveDonorId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        frequency: 'monthly',
        amount: 50_000,
        startPeriod: '2026-09',
      },
      { now: NOW },
    );
    expect(inactiveDonor).toEqual({ ok: false, code: 'DONOR_INACTIVE' });

    // Valid creation: 2026-09 .. 2026-11 (3 periods)
    const created = await createPledge(
      tA.cashierCtx,
      deps(),
      {
        donorId: tA.donor1Id,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        frequency: 'monthly',
        amount: 100_000, // ৳1,000
        startPeriod: '2026-09',
      },
      { now: NOW },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    expect(created.data.periods.map((p) => p.period)).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(created.data.periods.every((p) => p.dueAmount === 100_000 && p.paidAmount === 0 && p.status === 'unpaid')).toBe(true);

    // Zero journal entries created for commitment
    const jeCount = await rows('SELECT COUNT(*) AS n FROM journal_entries WHERE tenant_id = ?', [tA.tenantId]);
    expect(Number(jeCount[0]!.n)).toBe(0);

    // Audit written
    const audits = await rows(
      "SELECT action FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'pledge.create'",
      [tA.tenantId, created.data.pledge.id],
    );
    expect(audits).toHaveLength(1);
  });

  it('allocates FIFO (partial -> paid via trigger), advance across future periods, and enforces idempotency + fund/head match', async () => {
    const created = await createPledge(
      tA.adminCtx,
      deps(),
      {
        donorId: tA.donor1Id,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        frequency: 'monthly',
        amount: 100_000, // ৳1,000
        startPeriod: '2026-09',
      },
      { now: NOW },
    );
    if (!created.ok) throw new Error(created.code);
    const pledgeId = created.data.pledge.id;

    // Cannot split across funds or use wrong head
    const mismatch = await recordPledgePayment(
      tA.adminCtx,
      deps(),
      {
        pledgeId,
        fundId: tA.mfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 100_000,
        idempotencyKey: key('mis'),
      },
      { now: NOW },
    );
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.code).toBe('PLEDGE_FUND_HEAD_MISMATCH');

    // 1. Partial payment of ৳400 -> 2026-09 becomes partial (paid=40000)
    const p1 = await recordPledgePayment(
      tA.cashierCtx,
      deps(),
      {
        pledgeId,
        paymentMethodId: tA.cashId,
        amount: 40_000,
        idempotencyKey: key('pay1'),
      },
      { now: NOW },
    );
    expect(p1.ok).toBe(true);
    if (!p1.ok) return;
    expect(p1.data.allocatedAmount).toBe(40_000);
    expect(p1.data.extraDonationAmount).toBe(0);
    expect(p1.data.receipt).not.toBeNull();

    let periodRows = await rows('SELECT period, due_amount, paid_amount, status FROM pledge_periods WHERE pledge_id = ? ORDER BY period', [pledgeId]);
    expect(periodRows[0]).toMatchObject({ period: '2026-09', paid_amount: 40_000, status: 'partial' });
    expect(periodRows[1]).toMatchObject({ period: '2026-10', paid_amount: 0, status: 'unpaid' });

    // 2. Payment of ৳3,100:
    //    - ৳600 finishes 2026-09 -> paid
    //    - ৳1,000 fills 2026-10 -> paid
    //    - ৳1,000 fills 2026-11 -> paid
    //    - ৳500 lazily creates advance 2026-12 -> partial (paid=50000)
    const idemKey2 = key('pay2');
    const p2 = await recordPledgePayment(
      tA.adminCtx,
      deps(),
      {
        pledgeId,
        paymentMethodId: tA.cashId,
        amount: 310_000,
        idempotencyKey: idemKey2,
      },
      { now: NOW },
    );
    expect(p2.ok).toBe(true);
    if (!p2.ok) return;
    expect(p2.data.replay).toBe(false);
    expect(p2.data.allocatedAmount).toBe(310_000);
    expect(p2.data.extraDonationAmount).toBe(0);
    expect(p2.data.allocations).toHaveLength(4);

    periodRows = await rows('SELECT period, due_amount, paid_amount, status FROM pledge_periods WHERE pledge_id = ? ORDER BY period', [pledgeId]);
    expect(periodRows).toEqual([
      { period: '2026-09', due_amount: 100_000, paid_amount: 100_000, status: 'paid' },
      { period: '2026-10', due_amount: 100_000, paid_amount: 100_000, status: 'paid' },
      { period: '2026-11', due_amount: 100_000, paid_amount: 100_000, status: 'paid' },
      { period: '2026-12', due_amount: 100_000, paid_amount: 50_000, status: 'partial' },
    ]);

    // Idempotency replay returns identical result without double allocation
    const replay = await recordPledgePayment(
      tA.adminCtx,
      deps(),
      {
        pledgeId,
        paymentMethodId: tA.cashId,
        amount: 310_000,
        idempotencyKey: idemKey2,
      },
      { now: NOW },
    );
    expect(replay.ok).toBe(true);
    if (replay.ok) {
      expect(replay.data.replay).toBe(true);
      expect(replay.data.entry.id).toBe(p2.data.entry.id);
      expect(replay.data.allocatedAmount).toBe(310_000);
    }
  });

  it('caps overpayment at endPeriod, leaves extraDonationAmount on entry, and surfaces it on receipt DTO', async () => {
    const created = await createPledge(
      tA.adminCtx,
      deps(),
      {
        donorId: tA.donor2Id,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        frequency: 'monthly',
        amount: 50_000, // ৳500
        startPeriod: '2026-11',
        endPeriod: '2026-12',
      },
      { now: NOW },
    );
    if (!created.ok) throw new Error(created.code);
    const pledgeId = created.data.pledge.id;

    // Pay ৳1,300 across max 2 periods (2026-11 + 2026-12 = ৳1,000) -> ৳300 extra donation
    const pay = await recordPledgePayment(
      tA.adminCtx,
      deps(),
      {
        pledgeId,
        paymentMethodId: tA.cashId,
        amount: 130_000,
        idempotencyKey: key('over'),
      },
      { now: NOW },
    );
    expect(pay.ok).toBe(true);
    if (!pay.ok) return;

    expect(pay.data.entry.amount).toBe(130_000);
    expect(pay.data.allocatedAmount).toBe(100_000);
    expect(pay.data.extraDonationAmount).toBe(30_000);

    const periodRows = await rows('SELECT period, paid_amount, status FROM pledge_periods WHERE pledge_id = ? ORDER BY period', [pledgeId]);
    expect(periodRows).toEqual([
      { period: '2026-11', paid_amount: 50_000, status: 'paid' },
      { period: '2026-12', paid_amount: 50_000, status: 'paid' },
    ]);

    // Surfaced on both public and staff receipt DTOs
    const pubReceipt = await getPublicReceiptByToken(db, pay.data.receipt!.shareToken);
    expect(pubReceipt?.pledgePeriods).toEqual(['2026-11', '2026-12']);
    expect(pubReceipt?.extraDonationAmount).toBe(30_000);

    const staffReceipt = await getTenantReceiptById(tA.adminCtx, deps(), pay.data.receipt!.id, NOW);
    expect(staffReceipt?.pledgePeriods).toEqual(['2026-11', '2026-12']);
    expect(staffReceipt?.extraDonationAmount).toBe(30_000);
  });

  it('preserves existing dueAmount snapshot when updatePledgeAmount changes pledge amount for future periods', async () => {
    const created = await createPledge(
      tA.adminCtx,
      deps(),
      {
        donorId: tA.donor2Id,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        frequency: 'monthly',
        amount: 80_000,
        startPeriod: '2026-10',
      },
      { now: NOW },
    );
    if (!created.ok) throw new Error(created.code);
    const pledgeId = created.data.pledge.id;

    // Update amount to 120_000
    const upd = await updatePledgeAmount(tA.adminCtx, deps(), { pledgeId, amount: 120_000 }, { now: NOW });
    expect(upd.ok).toBe(true);
    if (!upd.ok) return;
    expect(upd.data.pledge.amount).toBe(120_000);

    // Existing 2026-10 & 2026-11 keep dueAmount = 80_000; advance payment fills 80_000 + 80_000 and creates 2026-12 with dueAmount = 120_000
    const pay = await recordPledgePayment(
      tA.adminCtx,
      deps(),
      {
        pledgeId,
        paymentMethodId: tA.cashId,
        amount: 280_000,
        idempotencyKey: key('snap'),
      },
      { now: NOW },
    );
    expect(pay.ok).toBe(true);

    const periodRows = await rows('SELECT period, due_amount, paid_amount, status FROM pledge_periods WHERE pledge_id = ? ORDER BY period', [pledgeId]);
    expect(periodRows).toEqual([
      { period: '2026-10', due_amount: 80_000, paid_amount: 80_000, status: 'paid' },
      { period: '2026-11', due_amount: 80_000, paid_amount: 80_000, status: 'paid' },
      { period: '2026-12', due_amount: 120_000, paid_amount: 120_000, status: 'paid' },
    ]);

    const audits = await rows(
      "SELECT before, after FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'pledge.amount.update'",
      [tA.tenantId, pledgeId],
    );
    expect(audits).toHaveLength(1);
    expect(JSON.parse(String(audits[0]!.before))).toEqual({ amount: 80_000 });
    expect(JSON.parse(String(audits[0]!.after))).toEqual({ amount: 120_000 });
  });
});

describe('Pledges: pause, resume, cancel, explicit periodIds, and reversal integration', () => {
  it('pause waives current/future unpaid periods while leaving paid/partial untouched, blocks waived allocation, and resume restores current period only', async () => {
    const created = await createPledge(
      tA.adminCtx,
      deps(),
      {
        donorId: tA.donor1Id,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        frequency: 'monthly',
        amount: 60_000,
        startPeriod: '2026-10',
      },
      { now: NOW },
    );
    if (!created.ok) throw new Error(created.code);
    const pledgeId = created.data.pledge.id;

    // Pay ৳300 -> 2026-10 becomes partial; 2026-11 stays unpaid
    await recordPledgePayment(
      tA.adminCtx,
      deps(),
      { pledgeId, paymentMethodId: tA.cashId, amount: 30_000, idempotencyKey: key('pau1') },
      { now: NOW },
    );

    // Pause in 2026-11 -> 2026-11 (unpaid) becomes waived; 2026-10 (partial) stays partial
    const paused = await pausePledge(tA.adminCtx, deps(), { pledgeId }, { now: NOW });
    expect(paused.ok).toBe(true);
    if (!paused.ok) return;
    expect(paused.data.pledge.status).toBe('paused');

    let periodRows = await rows('SELECT id, period, status FROM pledge_periods WHERE pledge_id = ? ORDER BY period', [pledgeId]);
    expect(periodRows.map((r) => ({ period: r.period, status: r.status }))).toEqual([
      { period: '2026-10', status: 'partial' },
      { period: '2026-11', status: 'waived' },
    ]);

    const waivedPeriodId = String(periodRows[1]!.id);
    // Attempting to pay explicitly picked waived period returns ALLOC_PERIOD_WAIVED
    const waivedAttempt = await recordPledgePayment(
      tA.adminCtx,
      deps(),
      {
        pledgeId,
        paymentMethodId: tA.cashId,
        amount: 60_000,
        periodIds: [waivedPeriodId],
        idempotencyKey: key('waiv'),
      },
      { now: NOW },
    );
    expect(waivedAttempt).toEqual({ ok: false, code: 'ALLOC_PERIOD_WAIVED', fieldErrors: { periodIds: ['waived'] } });

    // Attempting FIFO payment while paused returns PLEDGE_NOT_ACTIVE
    const pausedPay = await recordPledgePayment(
      tA.adminCtx,
      deps(),
      { pledgeId, paymentMethodId: tA.cashId, amount: 60_000, idempotencyKey: key('paufifo') },
      { now: NOW },
    );
    expect(pausedPay).toEqual({ ok: false, code: 'PLEDGE_NOT_ACTIVE' });

    // Resume in 2027-01: 2026-11 stays waived, 2026-12 materialized as waived, 2027-01 created as unpaid!
    const JAN_2027 = new Date('2027-01-15T06:00:00Z');
    const resumed = await resumePledge(tA.adminCtx, deps(), { pledgeId }, { now: JAN_2027 });
    expect(resumed.ok).toBe(true);

    periodRows = await rows('SELECT id, period, status FROM pledge_periods WHERE pledge_id = ? ORDER BY period', [pledgeId]);
    expect(periodRows.map((r) => ({ period: r.period, status: r.status }))).toEqual([
      { period: '2026-10', status: 'partial' },
      { period: '2026-11', status: 'waived' },
      { period: '2026-12', status: 'waived' },
      { period: '2027-01', status: 'unpaid' },
    ]);

    // Cancel pledge in 2027-01 -> 2027-01 becomes waived, 2026-10 stays partial
    const cancelled = await cancelPledge(tA.adminCtx, deps(), { pledgeId }, { now: JAN_2027 });
    expect(cancelled.ok).toBe(true);
    periodRows = await rows('SELECT id, period, status FROM pledge_periods WHERE pledge_id = ? ORDER BY period', [pledgeId]);
    expect(periodRows.map((r) => ({ period: r.period, status: r.status }))).toEqual([
      { period: '2026-10', status: 'partial' },
      { period: '2026-11', status: 'waived' },
      { period: '2026-12', status: 'waived' },
      { period: '2027-01', status: 'waived' },
    ]);
  });

  it('reverseEntry inserts negative mirrored allocations and restores period status (paid -> partial -> unpaid)', async () => {
    const created = await createPledge(
      tA.adminCtx,
      deps(),
      {
        donorId: tA.donor1Id,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        frequency: 'monthly',
        amount: 100_000,
        startPeriod: '2026-10',
      },
      { now: NOW },
    );
    if (!created.ok) throw new Error(created.code);
    const pledgeId = created.data.pledge.id;

    // Payment 1: ৳600 -> 2026-10 becomes partial (paid=60000)
    const pay1 = await recordPledgePayment(
      tA.adminCtx,
      deps(),
      { pledgeId, paymentMethodId: tA.cashId, amount: 60_000, idempotencyKey: key('rv1') },
      { now: NOW },
    );
    if (!pay1.ok) throw new Error(pay1.code);

    // Payment 2: ৳1,400 -> finishes 2026-10 (40_000 -> paid) and fills 2026-11 (100_000 -> paid)
    const pay2 = await recordPledgePayment(
      tA.adminCtx,
      deps(),
      { pledgeId, paymentMethodId: tA.cashId, amount: 140_000, idempotencyKey: key('rv2') },
      { now: NOW },
    );
    if (!pay2.ok) throw new Error(pay2.code);

    // Reverse Payment 2 -> 2026-10 restores to partial (paid=60000), 2026-11 restores to unpaid (paid=0)
    const rev2 = await reverseEntry(
      tA.adminCtx,
      deps(),
      { entryId: pay2.data.entry.id, reason: 'Duplicate bank deposit', idempotencyKey: key('rev2') },
      { now: NOW },
    );
    expect(rev2.ok).toBe(true);
    if (!rev2.ok) return;

    const negAllocs = await rows('SELECT amount FROM pledge_allocations WHERE entry_id = ? ORDER BY amount', [
      rev2.data.entry.id,
    ]);
    expect(negAllocs.map((a) => a.amount)).toEqual([-100_000, -40_000]);

    let periodRows = await rows('SELECT period, paid_amount, status FROM pledge_periods WHERE pledge_id = ? ORDER BY period', [pledgeId]);
    expect(periodRows).toEqual([
      { period: '2026-10', paid_amount: 60_000, status: 'partial' },
      { period: '2026-11', paid_amount: 0, status: 'unpaid' },
    ]);

    // Reverse Payment 1 -> 2026-10 restores to unpaid (paid=0)
    const rev1 = await reverseEntry(
      tA.adminCtx,
      deps(),
      { entryId: pay1.data.entry.id, reason: 'Wrong donor', idempotencyKey: key('rev1') },
      { now: NOW },
    );
    expect(rev1.ok).toBe(true);

    periodRows = await rows('SELECT period, paid_amount, status FROM pledge_periods WHERE pledge_id = ? ORDER BY period', [pledgeId]);
    expect(periodRows).toEqual([
      { period: '2026-10', paid_amount: 0, status: 'unpaid' },
      { period: '2026-11', paid_amount: 0, status: 'unpaid' },
    ]);

    // Explicitly pick 2026-11 only (skipping 2026-10)
    const novId = String((await rows("SELECT id FROM pledge_periods WHERE pledge_id = ? AND period = '2026-11'", [pledgeId]))[0]!.id);
    const pickPay = await recordPledgePayment(
      tA.adminCtx,
      deps(),
      {
        pledgeId,
        paymentMethodId: tA.cashId,
        amount: 100_000,
        periodIds: [novId],
        idempotencyKey: key('picknov'),
      },
      { now: NOW },
    );
    expect(pickPay.ok).toBe(true);

    periodRows = await rows('SELECT period, paid_amount, status FROM pledge_periods WHERE pledge_id = ? ORDER BY period', [pledgeId]);
    expect(periodRows).toEqual([
      { period: '2026-10', paid_amount: 0, status: 'unpaid' },
      { period: '2026-11', paid_amount: 100_000, status: 'paid' },
    ]);

    // Re-picking already paid 2026-11 fails
    const repickPaid = await recordPledgePayment(
      tA.adminCtx,
      deps(),
      {
        pledgeId,
        paymentMethodId: tA.cashId,
        amount: 50_000,
        periodIds: [novId],
        idempotencyKey: key('repick'),
      },
      { now: NOW },
    );
    expect(repickPaid).toEqual({ ok: false, code: 'INVALID_INPUT', fieldErrors: { periodIds: ['alreadyPaid'] } });
  });

  it('builds 12-cell matrix with Intl month names and enforces RBAC, tenant isolation, and suspended read-only', async () => {
    // Collector cannot list, create, update, pause, or pay pledges
    await expect(listPledgesData(tA.collectorCtx, deps(), { year: 2026, locale: 'bn' }, NOW)).rejects.toThrow(/FORBIDDEN/);
    expect(
      await createPledge(
        tA.collectorCtx,
        deps(),
        {
          donorId: tA.donor1Id,
          fundId: tA.gfId,
          headId: tA.donHeadId,
          frequency: 'monthly',
          amount: 50_000,
          startPeriod: '2026-11',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Create pledge in Tenant A
    const created = await createPledge(
      tA.adminCtx,
      deps(),
      {
        donorId: tA.donor1Id,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        frequency: 'monthly',
        amount: 50_000,
        startPeriod: '2026-10',
      },
      { now: NOW },
    );
    if (!created.ok) throw new Error(created.code);
    const pledgeAId = created.data.pledge.id;

    // Tenant B cannot view or mutate Tenant A's pledge
    const dataB = await listPledgesData(tB.adminCtx, deps(), { year: 2026, locale: 'en' }, NOW);
    expect(dataB.pledges.some((p) => p.id === pledgeAId)).toBe(false);
    expect(await updatePledgeAmount(tB.adminCtx, deps(), { pledgeId: pledgeAId, amount: 90_000 }, { now: NOW })).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    expect(
      await recordPledgePayment(
        tB.adminCtx,
        deps(),
        { pledgeId: pledgeAId, paymentMethodId: tB.cashId, amount: 50_000, idempotencyKey: key('xten') },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Matrix check for Tenant A
    const dataA = await listPledgesData(tA.adminCtx, deps(), { year: 2026, locale: 'bn' }, NOW);
    expect(dataA.monthLabels).toHaveLength(12);
    expect(dataA.monthLabels[0]!.period).toBe('2026-01');
    const card = dataA.pledges.find((p) => p.id === pledgeAId)!;
    expect(card.cells).toHaveLength(12);
    expect(card.cells.find((c) => c.period === '2026-09')?.status).toBe('not_yet');
    expect(card.cells.find((c) => c.period === '2026-10')?.status).toBe('unpaid');
    expect(card.cells.find((c) => c.period === '2026-11')?.status).toBe('unpaid');
    expect(card.cells.find((c) => c.period === '2026-12')?.status).toBe('not_yet');

    // Suspended tenant: reads work cleanly, writes fail with TENANT_SUSPENDED
    await exec("UPDATE tenants SET status = 'suspended' WHERE id = ?", [tA.tenantId]);
    const suspendedAdminCtx = (await resolveCtx(db, tA.adminCtx.user, tA.slug))!;
    const readSuspended = await listPledgesData(suspendedAdminCtx, deps(), { year: 2026, locale: 'bn' }, NOW);
    expect(readSuspended.pledges.length).toBeGreaterThan(0);
    const december = await listPledgesData(suspendedAdminCtx, deps(), { year: 2026, locale: 'bn' }, new Date('2026-11-30T18:00:00Z'));
    const decemberCard = december.pledges.find((pledge) => pledge.id === pledgeAId);
    expect(decemberCard?.cells.find((cell) => cell.period === '2026-12')).toMatchObject({
      periodId: null, status: 'unpaid', dueAmount: 50_000,
    });
    expect(decemberCard).toMatchObject({ arrearsCount: 3, arrearsAmount: 150_000 });

    expect(
      await createPledge(
        suspendedAdminCtx,
        deps(),
        {
          donorId: tA.donor1Id,
          fundId: tA.gfId,
          headId: tA.donHeadId,
          frequency: 'monthly',
          amount: 50_000,
          startPeriod: '2026-11',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });
    expect(
      await recordPledgePayment(
        suspendedAdminCtx,
        deps(),
        { pledgeId: pledgeAId, paymentMethodId: tA.cashId, amount: 50_000, idempotencyKey: key('susp') },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });
  });
});

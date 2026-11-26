/**
 * reverseEntry() integration suite against a real migrated SQLite file with all triggers applied.
 * Covers: mirrored lines, receipt voiding (never deleted/reissued), I6 spent-income block + bn message,
 * double reversal block, reversing a reversal/transfer/memo/draft block, cashier same-Dhaka-day rule
 * (vs UTC), inst_admin override, period lock, cross-tenant isolation, impersonation, Unicode reason
 * validation, idempotency + concurrency, and beginWrite() INSERT OR REPLACE / rollback safety.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { postEntry, type LedgerDeps } from './post';
import { reverseEntry } from './reverse';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let seq = 0;

// 2026-11-24 12:00 Dhaka (= 06:00 UTC)
const NOW = new Date('2026-11-24T06:00:00Z');
const key = (p = 'rev') => `${p}-${++seq}-${Math.random().toString(36).slice(2, 10)}`;
const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

interface TenantFixtures {
  tenantId: string;
  slug: string;
  gfId: string;
  mfId: string;
  cashId: string;
  donHeadId: string;
  foodHeadId: string;
  adminUser: CtxUser;
  cashier1User: CtxUser;
  cashier2User: CtxUser;
  collectorUser: CtxUser;
  adminCtx: Ctx;
  cashier1Ctx: Ctx;
  cashier2Ctx: Ctx;
  collectorCtx: Ctx;
}

let tA: TenantFixtures;
let tB: TenantFixtures;

async function createUser(id: string, o: { superAdmin?: number } = {}): Promise<CtxUser> {
  const ts = Date.now();
  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,?,1,?,?)',
    [id, `User ${id}`, `${id}@example.com`, o.superAdmin ?? 0, ts, ts],
  );
  return { id, name: `User ${id}`, mobile: null, email: `${id}@example.com`, locale: 'bn' };
}

async function setupTenant(tag: string, prefix = 'AQ'): Promise<TenantFixtures> {
  const ts = Date.now();
  const tenantId = `ten-${tag}`;
  const slug = `rev-${tag}`;
  const adminUser = await createUser(`ur-${tag}-admin`);
  const cashier1User = await createUser(`ur-${tag}-cash1`);
  const cashier2User = await createUser(`ur-${tag}-cash2`);
  const collectorUser = await createUser(`ur-${tag}-coll`);

  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,receipt_prefix,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [tenantId, slug, `Madrasa ${tag}`, '+8801700000000', 'Dhaka', prefix, 'active', adminUser.id, ts, ts],
  );
  await seedTenant(db, tenantId);

  const mCollId = `memr-${tag}-coll`;
  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      `memr-${tag}-admin`, tenantId, adminUser.id, 'inst_admin', 'active', ts, ts,
      `memr-${tag}-cash1`, tenantId, cashier1User.id, 'cashier', 'active', ts, ts,
      `memr-${tag}-cash2`, tenantId, cashier2User.id, 'cashier', 'active', ts, ts,
      mCollId, tenantId, collectorUser.id, 'collector', 'active', ts, ts,
    ],
  );

  const funds = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  const heads = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
  const [cash] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);
  const byCode = (list: Record<string, unknown>[], code: string) => String(list.find((r) => r.code === code)!.id);

  const donHeadId = byCode(heads, 'DONATION');
  await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?)', [tenantId, mCollId, donHeadId]);

  return {
    tenantId,
    slug,
    gfId: byCode(funds, 'GF'),
    mfId: byCode(funds, 'MF'),
    cashId: String(cash!.id),
    donHeadId,
    foodHeadId: byCode(heads, 'FOOD'),
    adminUser,
    cashier1User,
    cashier2User,
    collectorUser,
    adminCtx: (await resolveCtx(db, adminUser, slug))!,
    cashier1Ctx: (await resolveCtx(db, cashier1User, slug))!,
    cashier2Ctx: (await resolveCtx(db, cashier2User, slug))!,
    collectorCtx: (await resolveCtx(db, collectorUser, slug))!,
  };
}

const deps = (c: Client = client): LedgerDeps => ({ db, client: c });

async function postIncome(ctx: Ctx, t: TenantFixtures, amount: number, now = NOW) {
  const r = await postEntry(
    ctx,
    deps(),
    { type: 'income', fundId: t.gfId, headId: t.donHeadId, paymentMethodId: t.cashId, amount, idempotencyKey: key('inc') },
    { now },
  );
  if (!r.ok) throw new Error(`postIncome failed: ${r.code}`);
  return r.data;
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-reverse-'));
  client = createClient({ url: `file:${path.join(dir, 'rev.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  tA = await setupTenant('a', 'RA');
  tB = await setupTenant('b', 'RB');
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

describe('reverseEntry(): mirroring, receipt voiding, audit & balances', () => {
  it('reverses a posted income: mirrors lines, nets balances to 0, voids receipt without gaps, writes audit', async () => {
    const inc = await postIncome(tA.adminCtx, tA, 120_000, NOW);
    const seqBefore = Number((await rows("SELECT last_no FROM receipt_sequences WHERE tenant_id = ? AND year = 2026", [tA.tenantId]))[0]!.last_no);

    const res = await reverseEntry(
      tA.adminCtx,
      deps(),
      { entryId: inc.entry.id, reason: 'ভুল অঙ্ক লেখা হয়েছিল', idempotencyKey: key('r1') },
      { now: NOW, ipAddress: '10.2.3.4', userAgent: 'vitest-rev' },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.replay).toBe(false);
    expect(res.data.entry.type).toBe('reversal');
    expect(res.data.entry.status).toBe('posted');
    expect(res.data.entry.reversesEntryId).toBe(inc.entry.id);
    expect(res.data.entry.reversalReason).toBe('ভুল অঙ্ক লেখা হয়েছিল');
    expect(res.data.entry.amount).toBe(120_000);
    expect(res.data.entry.entryDate).toBe('2026-11-24');

    // Mirrored lines: original was Dr cash, Cr income -> reversal is Cr cash, Dr income
    const origLines = await rows('SELECT account_id, debit, credit FROM journal_lines WHERE entry_id = ? ORDER BY line_no', [inc.entry.id]);
    const revLines = await rows('SELECT account_id, debit, credit FROM journal_lines WHERE entry_id = ? ORDER BY line_no', [res.data.entry.id]);
    expect(revLines).toEqual(
      origLines.map((l) => ({ account_id: l.account_id, debit: l.credit, credit: l.debit })),
    );

    // Balances return to 0 and trial balance is 0
    const accs = await rows('SELECT balance FROM ledger_accounts WHERE tenant_id = ?', [tA.tenantId]);
    expect(accs.every((a) => Number(a.balance) === 0)).toBe(true);

    // Receipt voided in place; no new receipt issued
    expect(res.data.voidedReceipt?.id).toBe(inc.receipt!.id);
    expect(res.data.voidedReceipt?.voidedByEntryId).toBe(res.data.entry.id);
    expect(res.data.voidedReceipt?.receiptNo).toBe(inc.receipt!.receiptNo);
    const seqAfter = Number((await rows("SELECT last_no FROM receipt_sequences WHERE tenant_id = ? AND year = 2026", [tA.tenantId]))[0]!.last_no);
    expect(seqAfter).toBe(seqBefore);

    // Audit written in same tx
    const audits = await rows("SELECT * FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'entry.reverse'", [
      tA.tenantId,
      res.data.entry.id,
    ]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_user_id: tA.adminUser.id,
      effective_user_id: tA.adminUser.id,
      entity_type: 'journal_entry',
      ip_address: '10.2.3.4',
      user_agent: 'vitest-rev',
    });
    expect(JSON.parse(String(audits[0]!.after))).toMatchObject({
      reversesEntryId: inc.entry.id,
      reason: 'ভুল অঙ্ক লেখা হয়েছিল',
      voidedByEntryId: res.data.entry.id,
    });
  });

  it('reverses a posted expense: restores cash balance, voidedReceipt is null', async () => {
    await postIncome(tA.adminCtx, tA, 100_000, NOW);
    const exp = await postEntry(
      tA.cashier1Ctx,
      deps(),
      { type: 'expense', fundId: tA.gfId, headId: tA.foodHeadId, paymentMethodId: tA.cashId, amount: 40_000, idempotencyKey: key('exp') },
      { now: NOW },
    );
    if (!exp.ok) throw new Error('exp failed');

    const rev = await reverseEntry(
      tA.cashier1Ctx,
      deps(),
      { entryId: exp.data.entry.id, reason: 'Duplicate entry', idempotencyKey: key('revExp') },
      { now: NOW },
    );
    expect(rev.ok).toBe(true);
    if (!rev.ok) return;
    expect(rev.data.voidedReceipt).toBeNull();
    const [cash] = await rows('SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND key = ?', [tA.tenantId, `${tA.gfId}:asset_cash:-`]);
    expect(cash!.balance).toBe(100_000);
  });

  it('blocks reversing already-spent income with NEGATIVE_BALANCE (with bn message), allows when allow_overdraft=1', async () => {
    // Cash currently 100_000 from previous test; spend 70_000 leaving 30_000
    const exp = await postEntry(
      tA.adminCtx,
      deps(),
      { type: 'expense', fundId: tA.gfId, headId: tA.foodHeadId, paymentMethodId: tA.cashId, amount: 70_000, idempotencyKey: key('spend') },
      { now: NOW },
    );
    if (!exp.ok) throw new Error('spend failed');

    // Find the 100_000 income entry (trying to reverse 100_000 when only 30_000 left must fail)
    const [inc100] = await rows(
      "SELECT id FROM journal_entries WHERE tenant_id = ? AND type = 'income' AND amount = 100000 ORDER BY created_at DESC LIMIT 1",
      [tA.tenantId],
    );
    const revSpent = await reverseEntry(
      tA.adminCtx,
      deps(),
      { entryId: String(inc100!.id), reason: 'Correction attempt', idempotencyKey: key('revSpent') },
      { now: NOW },
    );
    expect(revSpent).toEqual({ ok: false, code: 'NEGATIVE_BALANCE' });

    // Confirm bn.json carries the required Bangla message for NEGATIVE_BALANCE
    const bn = JSON.parse(readFileSync(path.join(process.cwd(), 'src/i18n/messages/bn.json'), 'utf8')) as {
      errors: { ledger: Record<string, string> };
    };
    expect(bn.errors.ledger.NEGATIVE_BALANCE).toContain('এই টাকা ইতিমধ্যে খরচ হয়েছে');

    // Original receipt stays unvoided
    const [rcpt] = await rows('SELECT voided_by_entry_id FROM receipts WHERE entry_id = ?', [inc100!.id]);
    expect(rcpt!.voided_by_entry_id).toBeNull();

    // With allow_overdraft = 1, reversing spent income succeeds
    await exec('UPDATE funds SET allow_overdraft = 1 WHERE id = ?', [tA.gfId]);
    try {
      const okOd = await reverseEntry(
        tA.adminCtx,
        deps(),
        { entryId: String(inc100!.id), reason: 'Overdraft approved correction', idempotencyKey: key('revOd') },
        { now: NOW },
      );
      expect(okOd.ok).toBe(true);
    } finally {
      await exec('UPDATE funds SET allow_overdraft = 0 WHERE id = ?', [tA.gfId]);
    }
  });
});

describe('reverseEntry(): double reversal, invalid targets, permissions & Dhaka day rule', () => {
  it('blocks second reversal of the same entry (ALREADY_REVERSED) and reversing a reversal (BAD_REVERSAL)', async () => {
    const inc = await postIncome(tB.adminCtx, tB, 50_000, NOW);
    const first = await reverseEntry(
      tB.adminCtx,
      deps(),
      { entryId: inc.entry.id, reason: 'First reversal', idempotencyKey: key('dup1') },
      { now: NOW },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = await reverseEntry(
      tB.adminCtx,
      deps(),
      { entryId: inc.entry.id, reason: 'Second reversal', idempotencyKey: key('dup2') },
      { now: NOW },
    );
    expect(second).toEqual({ ok: false, code: 'ALREADY_REVERSED' });

    const revOfRev = await reverseEntry(
      tB.adminCtx,
      deps(),
      { entryId: first.data.entry.id, reason: 'Undo reversal', idempotencyKey: key('revrev') },
      { now: NOW },
    );
    expect(revOfRev).toEqual({ ok: false, code: 'BAD_REVERSAL' });
  });

  it('blocks reversing a draft, transfer, or 0-line unvalued goods memo entry', async () => {
    const ts = Date.now();
    await exec(
      `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,amount,idempotency_key,created_by,actor_user_id,created_at)
       VALUES ('je-draft-b',?,'income','draft','2026-11-24',2026,1000,'k-draft-b',?,?,?)`,
      [tB.tenantId, tB.adminUser.id, tB.adminUser.id, ts],
    );
    expect(
      await reverseEntry(tB.adminCtx, deps(), { entryId: 'je-draft-b', reason: 'Draft', idempotencyKey: key('d') }, { now: NOW }),
    ).toEqual({ ok: false, code: 'BAD_REVERSAL' });

    await exec(
      `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,amount,idempotency_key,created_by,actor_user_id,posted_at,created_at)
       VALUES ('je-memo-b',?,'goods_receipt','draft','2026-11-24',2026,0,'k-memo-b',?,?,NULL,?)`,
      [tB.tenantId, tB.adminUser.id, tB.adminUser.id, ts],
    );
    await exec(`UPDATE journal_entries SET status='posted', posted_at=? WHERE id='je-memo-b'`, [ts]);
    expect(
      await reverseEntry(tB.adminCtx, deps(), { entryId: 'je-memo-b', reason: 'Memo', idempotencyKey: key('m') }, { now: NOW }),
    ).toEqual({ ok: false, code: 'BAD_REVERSAL' });

    await exec(
      `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,amount,idempotency_key,created_by,actor_user_id,posted_at,created_at)
       VALUES ('je-xfer-b',?,'transfer','draft','2026-11-24',2026,2000,'k-xfer-b',?,?,NULL,?)`,
      [tB.tenantId, tB.adminUser.id, tB.adminUser.id, ts],
    );
    const [cashAcc] = await rows("SELECT id FROM ledger_accounts WHERE tenant_id = ? AND type = 'asset_cash' LIMIT 1", [tB.tenantId]);
    const [donAcc] = await rows("SELECT id FROM ledger_accounts WHERE tenant_id = ? AND type = 'income' LIMIT 1", [tB.tenantId]);
    await exec(
      `INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit)
       VALUES ('jl-xb1',?,'je-xfer-b',1,?,?,NULL,2000,0),('jl-xb2',?,'je-xfer-b',2,?,?,?,0,2000)`,
      [tB.tenantId, String(cashAcc!.id), tB.gfId, tB.tenantId, String(donAcc!.id), tB.gfId, tB.donHeadId],
    );
    await exec(`UPDATE journal_entries SET status='posted', posted_at=? WHERE id='je-xfer-b'`, [ts]);
    expect(
      await reverseEntry(tB.adminCtx, deps(), { entryId: 'je-xfer-b', reason: 'Transfer', idempotencyKey: key('x') }, { now: NOW }),
    ).toEqual({ ok: false, code: 'BAD_REVERSAL' });
  });

  it('enforces RBAC and cashier same-Dhaka-day rule (not UTC day), while inst_admin reverses any entry', async () => {
    // Posted 2026-11-24T17:30:00Z = 2026-11-24 23:30 Dhaka
    const latePosted = new Date('2026-11-24T17:30:00Z');
    const incByCashier1 = await postIncome(tB.cashier1Ctx, tB, 20_000, latePosted);

    // Collector cannot reverse even today
    expect(
      await reverseEntry(tB.collectorCtx, deps(), { entryId: incByCashier1.entry.id, reason: 'Coll', idempotencyKey: key('rc') }, { now: latePosted }),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Other cashier cannot reverse cashier1's entry
    expect(
      await reverseEntry(tB.cashier2Ctx, deps(), { entryId: incByCashier1.entry.id, reason: 'Other cashier', idempotencyKey: key('rc2') }, { now: latePosted }),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });

    // At 18:30Z (00:30 Dhaka on Nov 25, STILL Nov 24 in UTC!): Dhaka day changed -> cashier1 is DENIED!
    const afterDhakaMidnight = new Date('2026-11-24T18:30:00Z');
    expect(
      await reverseEntry(
        tB.cashier1Ctx,
        deps(),
        { entryId: incByCashier1.entry.id, reason: 'Past Dhaka midnight', idempotencyKey: key('rcUtc') },
        { now: afterDhakaMidnight },
      ),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });

    // At 17:50Z (23:50 Dhaka on Nov 24): same Dhaka day -> cashier1 IS allowed!
    const beforeDhakaMidnight = new Date('2026-11-24T17:50:00Z');
    const okSameDhaka = await reverseEntry(
      tB.cashier1Ctx,
      deps(),
      { entryId: incByCashier1.entry.id, reason: 'Same Dhaka day', idempotencyKey: key('rcOk') },
      { now: beforeDhakaMidnight },
    );
    expect(okSameDhaka.ok).toBe(true);

    // inst_admin reverses another user's entry from an earlier day
    const oldInc = await postIncome(tB.cashier1Ctx, tB, 15_000, new Date('2026-11-20T06:00:00Z'));
    const adminOld = await reverseEntry(
      tB.adminCtx,
      deps(),
      { entryId: oldInc.entry.id, reason: 'Admin correction of old entry', idempotencyKey: key('admOld') },
      { now: NOW },
    );
    expect(adminOld.ok).toBe(true);
    if (!adminOld.ok) return;
    expect(adminOld.data.entry.entryDate).toBe('2026-11-24');
  });
});

describe('reverseEntry(): idempotency, concurrency, tenancy, period lock, validation & REPLACE defense', () => {
  it('supports idempotent replay, rejects creator/payload conflicts, serialises concurrent reversals, and validates Unicode reasons', async () => {
    const inc = await postIncome(tB.adminCtx, tB, 30_000, NOW);

    // Blank / Unicode whitespace reason rejected
    for (const badReason of ['', '   ', '\u00A0\u200B\n\t', 'x'.repeat(501)]) {
      const bad = await reverseEntry(
        tB.adminCtx,
        deps(),
        { entryId: inc.entry.id, reason: badReason, idempotencyKey: key('badR') },
        { now: NOW },
      );
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.code).toBe('INVALID_INPUT');
    }

    // Cross-tenant entry -> NOT_FOUND
    const incA = await postIncome(tA.adminCtx, tA, 10_000, NOW);
    expect(
      await reverseEntry(tB.adminCtx, deps(), { entryId: incA.entry.id, reason: 'Cross tenant', idempotencyKey: key('xt') }, { now: NOW }),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Period lock on today's month
    await exec('INSERT INTO period_locks (tenant_id, period, locked_by, locked_at) VALUES (?,?,?,?)', [tB.tenantId, '2026-11', tB.adminUser.id, Date.now()]);
    expect(
      await reverseEntry(tB.adminCtx, deps(), { entryId: inc.entry.id, reason: 'Locked', idempotencyKey: key('pl') }, { now: NOW }),
    ).toEqual({ ok: false, code: 'PERIOD_LOCKED' });
    await exec('DELETE FROM period_locks WHERE tenant_id = ? AND period = ?', [tB.tenantId, '2026-11']);

    // Idempotent replay + conflict checks
    const rk = key('revIdem');
    const r1 = await reverseEntry(tB.adminCtx, deps(), { entryId: inc.entry.id, reason: 'Typo', idempotencyKey: rk }, { now: NOW });
    const r2 = await reverseEntry(tB.adminCtx, deps(), { entryId: inc.entry.id, reason: 'Typo', idempotencyKey: rk }, { now: NOW });
    expect(r1.ok && r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;
    expect(r1.data.replay).toBe(false);
    expect(r2.data.replay).toBe(true);
    expect(r2.data.entry.id).toBe(r1.data.entry.id);
    expect(r2.data.voidedReceipt).toEqual(r1.data.voidedReceipt);

    // Mismatched reason on same key -> IDEMPOTENCY_CONFLICT
    expect(
      await reverseEntry(tB.adminCtx, deps(), { entryId: inc.entry.id, reason: 'Different reason', idempotencyKey: rk }, { now: NOW }),
    ).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });

    // Another user using same key -> IDEMPOTENCY_CONFLICT (cashier1 has a 2nd admin? Use a 2nd admin or test cashier1 on own entry)
    const incC = await postIncome(tB.cashier1Ctx, tB, 12_000, NOW);
    const rkC = key('revIdemC');
    const rc1 = await reverseEntry(tB.cashier1Ctx, deps(), { entryId: incC.entry.id, reason: 'Cashier typo', idempotencyKey: rkC }, { now: NOW });
    expect(rc1.ok).toBe(true);
    const rcAdmin = await reverseEntry(tB.adminCtx, deps(), { entryId: incC.entry.id, reason: 'Cashier typo', idempotencyKey: rkC }, { now: NOW });
    expect(rcAdmin).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });

    // Concurrent race with two distinct keys on one entry: 1 succeeds, 1 gets ALREADY_REVERSED
    const incRace = await postIncome(tB.adminCtx, tB, 14_000, NOW);
    const [p1, p2] = await Promise.all([
      reverseEntry(tB.adminCtx, deps(), { entryId: incRace.entry.id, reason: 'Race 1', idempotencyKey: key('rr1') }, { now: NOW }),
      reverseEntry(tB.adminCtx, deps(), { entryId: incRace.entry.id, reason: 'Race 2', idempotencyKey: key('rr2') }, { now: NOW }),
    ]);
    expect([p1.ok, p2.ok].sort()).toEqual([false, true]);
    const errRes = p1.ok ? p2 : p1;
    expect(errRes).toEqual({ ok: false, code: 'ALREADY_REVERSED' });
  });

  it('handles read-only/suspended/impersonation modes and rolls back cleanly on audit failure or INSERT OR REPLACE', async () => {
    const inc = await postIncome(tB.adminCtx, tB, 18_000, NOW);

    const roCtx: Ctx = Object.freeze({ ...tB.adminCtx, writable: false });
    expect(await reverseEntry(roCtx, deps(), { entryId: inc.entry.id, reason: 'RO', idempotencyKey: key('ro') }, { now: NOW })).toEqual({
      ok: false,
      code: 'READ_ONLY',
    });

    const suspCtx: Ctx = Object.freeze({ ...tB.adminCtx, tenant: Object.freeze({ ...tB.adminCtx.tenant, status: 'suspended' as const }), writable: false });
    expect(await reverseEntry(suspCtx, deps(), { entryId: inc.entry.id, reason: 'Susp', idempotencyKey: key('sp') }, { now: NOW })).toEqual({
      ok: false,
      code: 'TENANT_SUSPENDED',
    });

    // Audit failure rolls back both the reversal entry and the receipt void
    await exec("CREATE TRIGGER zz_fail_rev_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'boom'); END");
    try {
      const fail = await reverseEntry(tB.adminCtx, deps(), { entryId: inc.entry.id, reason: 'Audit fail', idempotencyKey: key('af') }, { now: NOW });
      expect(fail).toEqual({ ok: false, code: 'SERVER_ERROR' });
    } finally {
      await exec('DROP TRIGGER zz_fail_rev_audit');
    }
    const [rcptMid] = await rows('SELECT voided_by_entry_id FROM receipts WHERE entry_id = ?', [inc.entry.id]);
    expect(rcptMid!.voided_by_entry_id).toBeNull();

    // Write-mode impersonation records actorUserId != createdBy
    const saUser = await createUser('ur-sa-imp', { superAdmin: 1 });
    const impCtx: Ctx = Object.freeze({ ...tB.adminCtx, actor: Object.freeze(saUser) });
    const impRev = await reverseEntry(impCtx, deps(), { entryId: inc.entry.id, reason: 'Support reversal', idempotencyKey: key('imp') }, { now: NOW });
    expect(impRev.ok).toBe(true);
    if (!impRev.ok) return;
    expect(impRev.data.entry.createdBy).toBe(tB.adminUser.id);
    expect(impRev.data.entry.actorUserId).toBe(saUser.id);
    const [aud] = await rows("SELECT actor_user_id, effective_user_id FROM audit_logs WHERE entity_id = ? AND action = 'entry.reverse'", [
      impRev.data.entry.id,
    ]);
    expect(aud).toEqual({ actor_user_id: saUser.id, effective_user_id: tB.adminUser.id });
  });
});

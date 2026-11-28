/**
 * postCashMove() & getBankMoveWorkspace() integration suite against a real migrated SQLite file
 * with all triggers applied.
 * Covers: cash->bank deposit, bank->cash withdraw, fund total liquid unchanged, negative balance guard,
 * same-method & cross-fund/cross-tenant rejection, collector FORBIDDEN, idempotency replay & conflict,
 * reversal restoring cash & bank balances, optional slip attachment storage & validation,
 * date bounds & period locks, and getDashboardData monthIncome/monthExpense unaffected.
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
import { getDashboardData } from '@/server/reports/dashboard';
import { getBankMoveWorkspace, postCashMove } from './cashMove';
import { postEntry, type LedgerDeps } from './post';
import { reverseEntry } from './reverse';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let seq = 0;

// 2026-11-24 12:00 Dhaka (= 06:00 UTC)
const NOW = new Date('2026-11-24T06:00:00Z');
const key = (p = 'cm') => `${p}-${++seq}-${Math.random().toString(36).slice(2, 10)}`;
const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) =>
  (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

interface TenantFixtures {
  tenantId: string;
  slug: string;
  gfId: string;
  mfId: string;
  cashId: string;
  bankId: string;
  bkashId: string;
  donHeadId: string;
  foodHeadId: string;
  adminUser: CtxUser;
  cashierUser: CtxUser;
  collectorUser: CtxUser;
  adminCtx: Ctx;
  cashierCtx: Ctx;
  collectorCtx: Ctx;
}

let tA: TenantFixtures;
let tB: TenantFixtures;

async function createUser(id: string): Promise<CtxUser> {
  const ts = Date.now();
  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
    [id, `User ${id}`, `${id}@example.com`, ts, ts],
  );
  return { id, name: `User ${id}`, mobile: null, email: `${id}@example.com`, locale: 'bn' };
}

async function setupTenant(tag: string, prefix = 'AQ'): Promise<TenantFixtures> {
  const ts = Date.now();
  const tenantId = `ten-cm-${tag}`;
  const slug = `cm-${tag}`;
  const adminUser = await createUser(`ucm-${tag}-admin`);
  const cashierUser = await createUser(`ucm-${tag}-cashier`);
  const collectorUser = await createUser(`ucm-${tag}-coll`);

  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,receipt_prefix,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [tenantId, slug, `Madrasa ${tag}`, '+8801700000000', 'Dhaka', prefix, 'active', adminUser.id, ts, ts],
  );
  await seedTenant(db, tenantId);

  const mCollId = `memcm-${tag}-coll`;
  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      `memcm-${tag}-admin`, tenantId, adminUser.id, 'inst_admin', 'active', ts, ts,
      `memcm-${tag}-cash`, tenantId, cashierUser.id, 'cashier', 'active', ts, ts,
      mCollId, tenantId, collectorUser.id, 'collector', 'active', ts, ts,
    ],
  );

  const funds = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  const heads = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
  const [cash] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);
  const bankId = `pmcm-${tag}-bank`;
  const bkashId = `pmcm-${tag}-bkash`;
  await exec(
    'INSERT INTO payment_methods (id,tenant_id,type,label,account_number,is_active,created_at) VALUES (?,?,?,?,?,1,?),(?,?,?,?,?,1,?)',
    [bankId, tenantId, 'bank', 'Islami Bank', '1234', ts, bkashId, tenantId, 'bkash', 'bKash Merchant', '01700000000', ts],
  );

  const byCode = (list: Record<string, unknown>[], code: string) => String(list.find((r) => r.code === code)!.id);
  const donHeadId = byCode(heads, 'DONATION');
  await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?)', [tenantId, mCollId, donHeadId]);

  return {
    tenantId,
    slug,
    gfId: byCode(funds, 'GF'),
    mfId: byCode(funds, 'MF'),
    cashId: String(cash!.id),
    bankId,
    bkashId,
    donHeadId,
    foodHeadId: byCode(heads, 'FOOD'),
    adminUser,
    cashierUser,
    collectorUser,
    adminCtx: (await resolveCtx(db, adminUser, slug))!,
    cashierCtx: (await resolveCtx(db, cashierUser, slug))!,
    collectorCtx: (await resolveCtx(db, collectorUser, slug))!,
  };
}

const deps = (c: Client = client): LedgerDeps => ({ db, client: c });

async function getAccountBalance(tenantId: string, accountKeyStr: string): Promise<number> {
  const [row] = await rows('SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND key = ?', [tenantId, accountKeyStr]);
  return row ? Number(row.balance) : 0;
}

async function getFundLiquidView(tenantId: string, fundId: string): Promise<number> {
  const [row] = await rows('SELECT liquid FROM v_fund_balances WHERE tenant_id = ? AND fund_id = ?', [tenantId, fundId]);
  return row ? Number(row.liquid) : 0;
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-cashmove-'));
  client = createClient({ url: `file:${path.join(dir, 'cm.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  tA = await setupTenant('a', 'CA');
  tB = await setupTenant('b', 'CB');

  // Seed ৳4,900 Cash income and ৳900 Cash expense in tA GF so net liquid = ৳4,000
  const inc = await postEntry(
    tA.adminCtx,
    deps(),
    { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, paymentMethodId: tA.cashId, amount: 490_000, idempotencyKey: key('seed-inc') },
    { now: NOW },
  );
  if (!inc.ok) throw new Error(`seed income failed: ${inc.code}`);
  const exp = await postEntry(
    tA.adminCtx,
    deps(),
    { type: 'expense', fundId: tA.gfId, headId: tA.foodHeadId, paymentMethodId: tA.cashId, amount: 90_000, idempotencyKey: key('seed-exp') },
    { now: NOW },
  );
  if (!exp.ok) throw new Error(`seed expense failed: ${exp.code}`);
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

describe('postCashMove() & getBankMoveWorkspace()', () => {
  it('posts cash -> bank deposit, keeps fund total liquid & dashboard income/expense unchanged, writes audit', async () => {
    const dashBefore = await getDashboardData(tA.adminCtx, deps(), NOW);
    const totalBefore = await getFundLiquidView(tA.tenantId, tA.gfId);
    expect(totalBefore).toBe(400_000);

    const res = await postCashMove(
      tA.cashierCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.bankId,
        amount: 250_000,
        memo: 'Deposit slip #101',
        idempotencyKey: key('dep'),
      },
      { now: NOW, ipAddress: '10.0.0.5', userAgent: 'vitest-cm' },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.replay).toBe(false);
    expect(res.data.entry.type).toBe('cash_move');
    expect(res.data.entry.status).toBe('posted');
    expect(res.data.entry.fundId).toBe(tA.gfId);
    expect(res.data.entry.headId).toBeNull();
    expect(res.data.entry.paymentMethodId).toBe(tA.bankId);
    expect(res.data.entry.amount).toBe(250_000);
    expect(res.data.entry.memo).toBe('Deposit slip #101');

    // Cash decreased by 250_000 (400_000 -> 150_000), Bank increased to 250_000
    expect(await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_cash:-`)).toBe(150_000);
    expect(await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_bank:${tA.bankId}`)).toBe(250_000);
    expect(await getFundLiquidView(tA.tenantId, tA.gfId)).toBe(400_000);

    // Dashboard monthIncome & monthExpense strictly unaffected
    const dashAfter = await getDashboardData(tA.adminCtx, deps(), NOW);
    expect(dashAfter.monthIncome).toBe(dashBefore.monthIncome);
    expect(dashAfter.monthExpense).toBe(dashBefore.monthExpense);
    expect(dashAfter.totalLiquid).toBe(dashBefore.totalLiquid);

    // Audit written in same tx
    const audits = await rows("SELECT * FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'cash_move.post'", [
      tA.tenantId,
      res.data.entry.id,
    ]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_user_id: tA.cashierUser.id,
      effective_user_id: tA.cashierUser.id,
      entity_type: 'journal_entry',
      ip_address: '10.0.0.5',
      user_agent: 'vitest-cm',
    });
  });

  it('posts bank -> cash withdraw and updates workspace per-account balances & labels', async () => {
    const res = await postCashMove(
      tA.cashierCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tA.bankId,
        toPaymentMethodId: tA.cashId,
        amount: 50_000,
        memo: 'Cheque #99',
        idempotencyKey: key('wd'),
      },
      { now: NOW },
    );

    expect(res.ok).toBe(true);
    expect(await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_cash:-`)).toBe(200_000);
    expect(await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_bank:${tA.bankId}`)).toBe(200_000);
    expect(await getFundLiquidView(tA.tenantId, tA.gfId)).toBe(400_000);

    const ws = await getBankMoveWorkspace(tA.cashierCtx, deps(), NOW);
    expect(ws.minDate).toBe('2026-11-17');
    expect(ws.backdateDays).toBe(7);
    const gf = ws.funds.find((f) => f.id === tA.gfId)!;
    expect(gf.cashBalance).toBe(200_000);
    expect(gf.totalLiquid).toBe(400_000);
    expect(gf.accounts.find((a) => a.pmType === 'cash')?.balance).toBe(200_000);
    expect(gf.accounts.find((a) => a.paymentMethodId === tA.bankId)?.balance).toBe(200_000);
    expect(gf.accounts.find((a) => a.paymentMethodId === tA.bkashId)?.balance).toBe(0);

    const latest = ws.recentMoves[0]!;
    expect(latest.fromLabel).toBe('Islami Bank');
    expect(latest.toLabel).toBe('Cash Box');
    expect(latest.amount).toBe(50_000);
    expect(latest.isReversed).toBe(false);
    expect(latest.canReverse).toBe(true);
  });

  it('blocks withdrawing more than bank balance with NEGATIVE_BALANCE and leaves balances unchanged', async () => {
    const res = await postCashMove(
      tA.adminCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tA.bankId,
        toPaymentMethodId: tA.cashId,
        amount: 300_000, // Bank only has 200_000
        idempotencyKey: key('overdraw'),
      },
      { now: NOW },
    );

    expect(res).toEqual({ ok: false, code: 'NEGATIVE_BALANCE' });
    expect(await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_cash:-`)).toBe(200_000);
    expect(await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_bank:${tA.bankId}`)).toBe(200_000);
  });

  it('rejects same-method moves, non-liquid / cross-fund trigger violations, and cross-tenant resources', async () => {
    const sameRes = await postCashMove(
      tA.adminCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tA.bankId,
        toPaymentMethodId: tA.bankId,
        amount: 10_000,
        idempotencyKey: key('same'),
      },
      { now: NOW },
    );
    expect(sameRes.ok).toBe(false);
    if (!sameRes.ok) {
      expect(sameRes.code).toBe('INVALID_INPUT');
      expect(sameRes.fieldErrors?.toPaymentMethodId).toContain('sameMethod');
    }

    // Two distinct 'cash' payment methods resolving to the same asset_cash account -> CASH_MOVE_INVALID
    const cash2Id = 'pmcm-a-cash2';
    await exec(
      'INSERT INTO payment_methods (id,tenant_id,type,label,is_active,created_at) VALUES (?,?,?,?,1,?)',
      [cash2Id, tA.tenantId, 'cash', 'Petty Cash', Date.now()],
    );
    const sameCashAcc = await postCashMove(
      tA.adminCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: cash2Id,
        amount: 10_000,
        idempotencyKey: key('samecash'),
      },
      { now: NOW },
    );
    expect(sameCashAcc).toEqual({ ok: false, code: 'CASH_MOVE_INVALID' });
    await exec('UPDATE payment_methods SET is_active = 0 WHERE id = ?', [cash2Id]);

    // Cross-tenant fund or payment method rejected cleanly with NOT_FOUND
    const xtFund = await postCashMove(
      tB.adminCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tB.cashId,
        toPaymentMethodId: tB.bankId,
        amount: 10_000,
        idempotencyKey: key('xtf'),
      },
      { now: NOW },
    );
    expect(xtFund).toEqual({ ok: false, code: 'NOT_FOUND' });

    const xtPm = await postCashMove(
      tB.adminCtx,
      deps(),
      {
        fundId: tB.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tB.bankId,
        amount: 10_000,
        idempotencyKey: key('xtp'),
      },
      { now: NOW },
    );
    expect(xtPm).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Direct DB trigger verification: je_before_post blocks cross-fund cash_move with LEDGER:CASH_MOVE_INVALID
    const badEntryId = 'je-cross-fund-test';
    const gfCashKey = `${tA.gfId}:asset_cash:-`;
    const [gfCash] = await rows('SELECT id FROM ledger_accounts WHERE tenant_id = ? AND key = ?', [tA.tenantId, gfCashKey]);
    const mfCashKey = `${tA.mfId}:asset_cash:-`;
    await exec(
      'INSERT OR IGNORE INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,payment_method_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,0,?)',
      ['la-mf-cash-test', tA.tenantId, tA.mfId, 'asset_cash', null, null, mfCashKey, 'MF Cash', Date.now()],
    );
    const [mfCash] = await rows('SELECT id FROM ledger_accounts WHERE tenant_id = ? AND key = ?', [tA.tenantId, mfCashKey]);
    const tx = await client.transaction('write');
    try {
      await tx.execute({
        sql: "INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,payment_method_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at) VALUES (?,?,'cash_move','draft','2026-11-24',2026,?,?,10000,0,?,?,?,?)",
        args: [badEntryId, tA.tenantId, tA.gfId, tA.cashId, key('badtrig'), tA.adminUser.id, tA.adminUser.id, Date.now()] as never,
      });
      await tx.execute({
        sql: 'INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES (?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?)',
        args: [
          'jl-bad-1', tA.tenantId, badEntryId, 1, String(mfCash!.id), tA.mfId, null, 10_000, 0,
          'jl-bad-2', tA.tenantId, badEntryId, 2, String(gfCash!.id), tA.gfId, null, 0, 10_000,
        ] as never,
      });
      await expect(
        tx.execute({
          sql: "UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = ?",
          args: [Date.now(), badEntryId] as never,
        }),
      ).rejects.toThrow(/CASH_MOVE_INVALID/);
    } finally {
      await tx.rollback();
    }
  });

  it('rejects collector with FORBIDDEN on both postCashMove and getBankMoveWorkspace, and blocks suspended tenant', async () => {
    const colPost = await postCashMove(
      tA.collectorCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.bankId,
        amount: 10_000,
        idempotencyKey: key('col'),
      },
      { now: NOW },
    );
    expect(colPost).toEqual({ ok: false, code: 'FORBIDDEN' });

    await expect(getBankMoveWorkspace(tA.collectorCtx, deps(), NOW)).rejects.toThrow(/FORBIDDEN/);

    // Suspended tenant blocked
    await exec("UPDATE tenants SET status = 'suspended' WHERE id = ?", [tA.tenantId]);
    const suspCtx = (await resolveCtx(db, tA.adminUser, tA.slug))!;
    const suspRes = await postCashMove(
      suspCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.bankId,
        amount: 10_000,
        idempotencyKey: key('susp'),
      },
      { now: NOW },
    );
    expect(suspRes).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });
    await exec("UPDATE tenants SET status = 'active' WHERE id = ?", [tA.tenantId]);
  });

  it('handles idempotency replay and rejects conflicting payload or different user with IDEMPOTENCY_CONFLICT', async () => {
    const idem = key('idem-cm');
    const payload = {
      fundId: tA.gfId,
      fromPaymentMethodId: tA.cashId,
      toPaymentMethodId: tA.bkashId,
      amount: 25_000,
      memo: 'bKash topup',
      idempotencyKey: idem,
    };

    const first = await postCashMove(tA.cashierCtx, deps(), payload, { now: NOW });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.replay).toBe(false);

    const cashAfterFirst = await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_cash:-`);
    const bkashAfterFirst = await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_mobile:${tA.bkashId}`);
    expect(cashAfterFirst).toBe(175_000);
    expect(bkashAfterFirst).toBe(25_000);

    // Exact replay -> same entry, replay: true, balances unchanged
    const replay = await postCashMove(tA.cashierCtx, deps(), payload, { now: NOW });
    expect(replay.ok).toBe(true);
    if (replay.ok) {
      expect(replay.data.replay).toBe(true);
      expect(replay.data.entry.id).toBe(first.data.entry.id);
    }
    expect(await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_cash:-`)).toBe(175_000);
    expect(await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_mobile:${tA.bkashId}`)).toBe(25_000);

    // Conflicting amount -> IDEMPOTENCY_CONFLICT
    const conflictAmt = await postCashMove(
      tA.cashierCtx,
      deps(),
      { ...payload, amount: 30_000 },
      { now: NOW },
    );
    expect(conflictAmt).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });

    // Different user reusing key -> IDEMPOTENCY_CONFLICT
    const conflictUser = await postCashMove(tA.adminCtx, deps(), payload, { now: NOW });
    expect(conflictUser).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('stores optional slip attachment, validates tenant R2 key, and counts attachments in workspace', async () => {
    const badAtt = await postCashMove(
      tA.cashierCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.bankId,
        amount: 10_000,
        idempotencyKey: key('bad-att'),
        attachments: [{ r2Key: `${tB.tenantId}/2026/11/slip.webp`, mime: 'image/webp', sizeBytes: 12_000 }],
      },
      { now: NOW },
    );
    expect(badAtt).toEqual({ ok: false, code: 'INVALID_ATTACHMENT' });

    const validKey = `${tA.tenantId}/2026/11/slip-01.webp`;
    const okAtt = await postCashMove(
      tA.cashierCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.bankId,
        amount: 10_000,
        idempotencyKey: key('ok-att'),
        attachments: [{ r2Key: validKey, mime: 'image/webp', sizeBytes: 24_500, width: 800, height: 600 }],
      },
      { now: NOW },
    );
    expect(okAtt.ok).toBe(true);
    if (!okAtt.ok) return;

    const atts = await rows(
      "SELECT * FROM attachments WHERE tenant_id = ? AND entity_type = 'journal_entry' AND entity_id = ?",
      [tA.tenantId, okAtt.data.entry.id],
    );
    expect(atts).toHaveLength(1);
    expect(atts[0]).toMatchObject({ r2_key: validKey, mime: 'image/webp', size_bytes: 24_500 });

    const ws = await getBankMoveWorkspace(tA.cashierCtx, deps(), NOW);
    const item = ws.recentMoves.find((m) => m.id === okAtt.data.entry.id)!;
    expect(item.attachmentCount).toBe(1);
  });

  it('reverses a cash_move entry, restores cash & bank balances, and keeps dashboard income/expense unaffected', async () => {
    const dashBefore = await getDashboardData(tA.adminCtx, deps(), NOW);
    const cashBefore = await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_cash:-`);
    const bankBefore = await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_bank:${tA.bankId}`);

    const mv = await postCashMove(
      tA.cashierCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.bankId,
        amount: 50_000,
        memo: 'To reverse',
        idempotencyKey: key('mv-rev'),
      },
      { now: NOW },
    );
    expect(mv.ok).toBe(true);
    if (!mv.ok) return;

    expect(await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_cash:-`)).toBe(cashBefore - 50_000);
    expect(await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_bank:${tA.bankId}`)).toBe(bankBefore + 50_000);

    const rev = await reverseEntry(
      tA.cashierCtx,
      deps(),
      { entryId: mv.data.entry.id, reason: 'Wrong deposit slip', idempotencyKey: key('rev-cm') },
      { now: NOW },
    );
    expect(rev.ok).toBe(true);
    if (!rev.ok) return;
    expect(rev.data.voidedReceipt).toBeNull();

    // Both accounts restored to exact pre-move balances
    expect(await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_cash:-`)).toBe(cashBefore);
    expect(await getAccountBalance(tA.tenantId, `${tA.gfId}:asset_bank:${tA.bankId}`)).toBe(bankBefore);
    expect(await getFundLiquidView(tA.tenantId, tA.gfId)).toBe(400_000);

    // Workspace shows isReversed = true and canReverse = false
    const ws = await getBankMoveWorkspace(tA.cashierCtx, deps(), NOW);
    const reversedItem = ws.recentMoves.find((m) => m.id === mv.data.entry.id)!;
    expect(reversedItem.isReversed).toBe(true);
    expect(reversedItem.canReverse).toBe(false);

    // Double reversal blocked
    const dupRev = await reverseEntry(
      tA.adminCtx,
      deps(),
      { entryId: mv.data.entry.id, reason: 'Second try', idempotencyKey: key('rev-cm-2') },
      { now: NOW },
    );
    expect(dupRev).toEqual({ ok: false, code: 'ALREADY_REVERSED' });

    // Dashboard monthIncome/monthExpense unaffected by cash_move + reversal
    const dashAfter = await getDashboardData(tA.adminCtx, deps(), NOW);
    expect(dashAfter.monthIncome).toBe(dashBefore.monthIncome);
    expect(dashAfter.monthExpense).toBe(dashBefore.monthExpense);
  });

  it('enforces Dhaka date bounds, period lock, and cross-tenant workspace isolation', async () => {
    const fut = await postCashMove(
      tA.adminCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.bankId,
        amount: 5_000,
        entryDate: '2026-11-25',
        idempotencyKey: key('fut'),
      },
      { now: NOW },
    );
    expect(fut).toEqual({ ok: false, code: 'FUTURE_DATE' });

    const back = await postCashMove(
      tA.adminCtx,
      deps(),
      {
        fundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.bankId,
        amount: 5_000,
        entryDate: '2026-11-10',
        idempotencyKey: key('back'),
      },
      { now: NOW },
    );
    expect(back).toEqual({ ok: false, code: 'BACKDATE_EXCEEDED' });

    // Lock 2026-11 for tB only
    await exec('INSERT INTO period_locks (tenant_id, period, locked_by, locked_at) VALUES (?,?,?,?)', [
      tB.tenantId,
      '2026-11',
      tB.adminUser.id,
      Date.now(),
    ]);
    const lockedRes = await postCashMove(
      tB.adminCtx,
      deps(),
      {
        fundId: tB.gfId,
        fromPaymentMethodId: tB.cashId,
        toPaymentMethodId: tB.bankId,
        amount: 5_000,
        idempotencyKey: key('lock'),
      },
      { now: NOW },
    );
    expect(lockedRes).toEqual({ ok: false, code: 'PERIOD_LOCKED' });

    // Tenant B workspace never leaks Tenant A's moves or balances
    const wsB = await getBankMoveWorkspace(tB.adminCtx, deps(), NOW);
    expect(wsB.recentMoves).toHaveLength(0);
    expect(wsB.funds.every((f) => f.totalLiquid === 0)).toBe(true);
  });
});

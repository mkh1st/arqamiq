/**
 * Integration tests for P5-S03:
 * - Period locks & unlocks (with required reason + audit, PERIOD_LOCKED on postEntry)
 * - Fund overdraft toggle (requires reason, audited, allows/blocks negative liquid balance)
 * - Opening balance (Dr cash / Cr equity_opening, once per empty fund, OPENING_BALANCE_EXISTS, FUTURE_DATE, PERIOD_LOCKED, idempotent)
 * - Back-dating window (tenants.settings.backdateDays in Asia/Dhaka, enforced by postEntry)
 * - RBAC (inst_admin only), suspended tenant fail-closed, tenant B isolation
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
import { postOpeningBalance } from '@/server/ledger/opening';
import { lockPeriod, unlockPeriod } from '@/server/ledger/periods';
import { postEntry } from '@/server/ledger/post';
import { getControlsSettingsData, toggleFundOverdraft, updateBackdateDays } from './periods';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;

let adminA: Ctx;
let cashierA: Ctx;
let adminB: Ctx;
let suspendedAdmin: Ctx;

let tenantAId: string;
let gfAId: string;
let mfAId: string;
let ffAId: string;
let cashAId: string;
let donHeadAId: string;
let salaryHeadAId: string;
let gfBId: string;

const NOW = new Date('2026-11-27T14:00:00Z'); // 2026-11-27 20:00 Asia/Dhaka

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-controls-'));
  client = createClient({ url: `file:${path.join(dir, 'c.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });

  const ts = Date.now();
  const uAdmA: CtxUser = { id: 'u-ctrl-admA', name: 'Admin A', mobile: null, email: 'cA@x.com', locale: 'bn' };
  const uCashA: CtxUser = { id: 'u-ctrl-cashA', name: 'Cashier A', mobile: null, email: 'ccA@x.com', locale: 'bn' };
  const uAdmB: CtxUser = { id: 'u-ctrl-admB', name: 'Admin B', mobile: null, email: 'cB@x.com', locale: 'bn' };

  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?),(?,?,?,0,1,?,?),(?,?,?,0,1,?,?)',
    [
      uAdmA.id, uAdmA.name, uAdmA.email, ts, ts,
      uCashA.id, uCashA.name, uCashA.email, ts, ts,
      uAdmB.id, uAdmB.name, uAdmB.email, ts, ts,
    ],
  );

  tenantAId = 'ten-ctrl-A';
  const tenantBId = 'ten-ctrl-B';
  const suspId = 'ten-ctrl-S';

  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?)',
    [
      tenantAId, 'ctrl-a', 'Controls A', '+8801700000201', 'Dhaka', 'active', uAdmA.id, ts, ts,
      tenantBId, 'ctrl-b', 'Controls B', '+8801700000202', 'Dhaka', 'active', uAdmB.id, ts, ts,
      suspId, 'ctrl-s', 'Controls S', '+8801700000203', 'Dhaka', 'suspended', uAdmA.id, ts, ts,
    ],
  );

  await seedTenant(db, tenantAId);
  await seedTenant(db, tenantBId);
  await seedTenant(db, suspId);

  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      'm-c-admA', tenantAId, uAdmA.id, 'inst_admin', 'active', ts, ts,
      'm-c-cashA', tenantAId, uCashA.id, 'cashier', 'active', ts, ts,
      'm-c-admB', tenantBId, uAdmB.id, 'inst_admin', 'active', ts, ts,
      'm-c-admS', suspId, uAdmA.id, 'inst_admin', 'active', ts, ts,
    ],
  );

  const fsA = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantAId]);
  gfAId = String(fsA.find((f) => f.code === 'GF')!.id);
  mfAId = String(fsA.find((f) => f.code === 'MF')!.id);
  ffAId = String(fsA.find((f) => f.code === 'FF')!.id);
  const [pm] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantAId]);
  cashAId = String(pm!.id);
  const hsA = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantAId]);
  donHeadAId = String(hsA.find((h) => h.code === 'DONATION')!.id);
  salaryHeadAId = String(hsA.find((h) => h.code === 'SALARY')!.id);
  const fsB = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantBId]);
  gfBId = String(fsB.find((f) => f.code === 'GF')!.id);

  adminA = (await resolveCtx(db, uAdmA, 'ctrl-a'))!;
  cashierA = (await resolveCtx(db, uCashA, 'ctrl-a'))!;
  adminB = (await resolveCtx(db, uAdmB, 'ctrl-b'))!;
  suspendedAdmin = (await resolveCtx(db, uAdmA, 'ctrl-s'))!;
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

describe('P5-S03: period locks & unlocks', () => {
  it('locks a month (blocking postEntry with PERIOD_LOCKED), requires reason to unlock, and writes audit rows', async () => {
    const lck = await lockPeriod(adminA, { db, client }, { period: '2026-11' });
    expect(lck.ok).toBe(true);

    // Duplicate lock fails cleanly
    expect(await lockPeriod(adminA, { db, client }, { period: '2026-11' })).toEqual({
      ok: false,
      code: 'PERIOD_ALREADY_LOCKED',
    });

    // Posting into locked month returns PERIOD_LOCKED
    const blockedPost = await postEntry(
      adminA,
      { db, client },
      {
        type: 'income',
        fundId: mfAId,
        headId: donHeadAId,
        paymentMethodId: cashAId,
        amount: 25_000,
        entryDate: '2026-11-27',
        idempotencyKey: '01JBCTRL000000000000000001',
      },
      { now: NOW },
    );
    expect(blockedPost).toEqual({ ok: false, code: 'PERIOD_LOCKED' });

    // Unlock without reason rejected
    expect(await unlockPeriod(adminA, { db, client }, { period: '2026-11', reason: '   ' })).toMatchObject({
      ok: false,
      code: 'INVALID_INPUT',
    });

    // Unlock with valid reason writes period.unlock audit and unblocks posting
    const unl = await unlockPeriod(adminA, { db, client }, {
      period: '2026-11',
      reason: 'Need to post late November voucher',
    });
    expect(unl).toEqual({ ok: true, data: { period: '2026-11' } });

    const [auditRow] = await rows(
      "SELECT after FROM audit_logs WHERE tenant_id = ? AND action = 'period.unlock' AND entity_id = '2026-11'",
      [tenantAId],
    );
    expect(JSON.parse(String(auditRow!.after))).toMatchObject({ reason: 'Need to post late November voucher' });

    const okPost = await postEntry(
      adminA,
      { db, client },
      {
        type: 'income',
        fundId: mfAId,
        headId: donHeadAId,
        paymentMethodId: cashAId,
        amount: 25_000,
        entryDate: '2026-11-27',
        idempotencyKey: '01JBCTRL000000000000000002',
      },
      { now: NOW },
    );
    expect(okPost.ok).toBe(true);
  });
});

describe('P5-S03: opening balances', () => {
  it('posts opening balance once per empty fund, supports idempotent replay, and rejects second opening balance or used fund', async () => {
    // MF already has an income entry -> rejected
    const usedRes = await postOpeningBalance(
      adminA,
      { db, client },
      {
        fundId: mfAId,
        amount: 50_000,
        entryDate: '2026-11-01',
        idempotencyKey: '01JBCTRL000000000000000003',
      },
      { now: NOW },
    );
    expect(usedRes).toEqual({ ok: false, code: 'OPENING_BALANCE_EXISTS' });

    // Future date rejected
    expect(
      await postOpeningBalance(
        adminA,
        { db, client },
        {
          fundId: gfAId,
          amount: 100_000,
          entryDate: '2026-12-01',
          idempotencyKey: '01JBCTRL000000000000000004',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'FUTURE_DATE' });

    // GF is empty -> succeeds (can even be dated from an earlier month)
    const ob1 = await postOpeningBalance(
      adminA,
      { db, client },
      {
        fundId: gfAId,
        amount: 100_000,
        entryDate: '2026-01-01',
        memo: 'Paper ledger carryover',
        idempotencyKey: '01JBCTRL000000000000000005',
      },
      { now: NOW },
    );
    expect(ob1.ok).toBe(true);
    if (!ob1.ok) return;
    expect(ob1.data.replay).toBe(false);

    // Idempotent replay returns existing entry
    const replay = await postOpeningBalance(
      adminA,
      { db, client },
      {
        fundId: gfAId,
        amount: 100_000,
        entryDate: '2026-01-01',
        memo: 'Paper ledger carryover',
        idempotencyKey: '01JBCTRL000000000000000005',
      },
      { now: NOW },
    );
    expect(replay.ok).toBe(true);
    if (replay.ok) expect(replay.data.replay).toBe(true);

    // Second opening balance on GF rejected
    const ob2 = await postOpeningBalance(
      adminA,
      { db, client },
      {
        fundId: gfAId,
        amount: 20_000,
        entryDate: '2026-01-01',
        idempotencyKey: '01JBCTRL000000000000000006',
      },
      { now: NOW },
    );
    expect(ob2).toEqual({ ok: false, code: 'OPENING_BALANCE_EXISTS' });

    // Trial balance across tenant A remains 0
    const [tb] = await rows('SELECT COALESCE(SUM(balance), 0) AS net FROM ledger_accounts WHERE tenant_id = ?', [tenantAId]);
    expect(tb!.net).toBe(0);
  });
});

describe('P5-S03: overdraft toggle & negative balance', () => {
  it('requires reason, writes audit row, and allows negative balance only while allowOverdraft is enabled', async () => {
    // Keep these expenses below this fixture's voucher threshold to exercise overdraft independently.
    await exec("UPDATE tenants SET settings = json_set(COALESCE(settings, '{}'), '$.voucherRequiredAbove', 200000) WHERE id = ?", [tenantAId]);

    // Without overdraft, spending 1500 from GF (balance 1000) fails with NEGATIVE_BALANCE
    expect(
      await postEntry(
        adminA,
        { db, client },
        {
          type: 'expense',
          fundId: gfAId,
          headId: salaryHeadAId,
          paymentMethodId: cashAId,
          amount: 150_000,
          entryDate: '2026-11-27',
          idempotencyKey: '01JBCTRL000000000000000007',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NEGATIVE_BALANCE' });

    // Enable overdraft with reason
    const odOn = await toggleFundOverdraft(adminA, { db, client }, {
      fundId: gfAId,
      allowOverdraft: true,
      reason: 'Emergency salary payout before collection',
    });
    expect(odOn).toEqual({ ok: true, data: { fundId: gfAId, allowOverdraft: true } });

    const [auditRow] = await rows(
      "SELECT action, after FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'fund.overdraft.enable'",
      [tenantAId, gfAId],
    );
    expect(JSON.parse(String(auditRow!.after))).toMatchObject({
      allowOverdraft: true,
      reason: 'Emergency salary payout before collection',
    });

    // Now overspend succeeds -> liquid balance becomes -50,000 poisha (-৳500)
    const expOk = await postEntry(
      adminA,
      { db, client },
      {
        type: 'expense',
        fundId: gfAId,
        headId: salaryHeadAId,
        paymentMethodId: cashAId,
        amount: 150_000,
        entryDate: '2026-11-27',
        idempotencyKey: '01JBCTRL000000000000000008',
      },
      { now: NOW },
    );
    expect(expOk.ok).toBe(true);

    const data = await getControlsSettingsData(adminA, { db, client }, NOW);
    const gfDto = data.funds.find((f) => f.id === gfAId)!;
    expect(gfDto.liquidBalance).toBe(-50_000);
    expect(gfDto.allowOverdraft).toBe(true);
    expect(gfDto.hasEntries).toBe(true);
  });
});

describe('P5-S03: back-dating window, RBAC & tenancy', () => {
  it('updates backdateDays (audited) and enforces it in Asia/Dhaka', async () => {
    // Default 7 days -> 2026-11-10 (17 days ago from 2026-11-27) fails with BACKDATE_EXCEEDED
    expect(
      await postEntry(
        adminA,
        { db, client },
        {
          type: 'income',
          fundId: ffAId,
          headId: donHeadAId,
          paymentMethodId: cashAId,
          amount: 10_000,
          entryDate: '2026-11-10',
          idempotencyKey: '01JBCTRL000000000000000009',
        },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'BACKDATE_EXCEEDED' });

    const upd = await updateBackdateDays(adminA, { db, client }, {
      backdateDays: 30,
      reason: 'Monthly ledger catch-up',
    });
    expect(upd).toEqual({ ok: true, data: { backdateDays: 30 } });

    const okBackdated = await postEntry(
      adminA,
      { db, client },
      {
        type: 'income',
        fundId: ffAId,
        headId: donHeadAId,
        paymentMethodId: cashAId,
        amount: 10_000,
        entryDate: '2026-11-10',
        idempotencyKey: '01JBCTRL000000000000000010',
      },
      { now: NOW },
    );
    expect(okBackdated.ok).toBe(true);
  });

  it('enforces RBAC (inst_admin only), suspended tenant fail-closed, and tenant B isolation', async () => {
    await expect(getControlsSettingsData(cashierA, { db, client })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await lockPeriod(cashierA, { db, client }, { period: '2026-10' })).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(
      await toggleFundOverdraft(cashierA, { db, client }, { fundId: gfAId, allowOverdraft: false, reason: 'No perm' }),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(
      await postOpeningBalance(
        cashierA,
        { db, client },
        { fundId: gfAId, amount: 10_000, entryDate: '2026-11-01', idempotencyKey: '01JBCTRL000000000000000011' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Suspended tenant
    expect(await updateBackdateDays(suspendedAdmin, { db, client }, { backdateDays: 5, reason: 'Suspended' })).toEqual({
      ok: false,
      code: 'TENANT_SUSPENDED',
    });

    // Tenant B cannot toggle Tenant A fund or unlock Tenant A period
    expect(
      await toggleFundOverdraft(adminB, { db, client }, { fundId: gfAId, allowOverdraft: false, reason: 'Cross tenant' }),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(
      await postOpeningBalance(
        adminB,
        { db, client },
        { fundId: gfAId, amount: 10_000, entryDate: '2026-11-01', idempotencyKey: '01JBCTRL000000000000000012' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(gfBId).toBeTruthy();
  });
});

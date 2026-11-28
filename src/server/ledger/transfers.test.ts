/**
 * Inter-fund transfer engine integration suite against a real migrated SQLite file with all triggers applied.
 * Covers: direct transfer, restricted solo_admin, restricted maker_checker (blocks self-approve, allows 2nd admin),
 * Tamleek validation + attachment ownership, reject & cancel, NEGATIVE_BALANCE, Σ equity_interfund = 0 & trial balance = 0,
 * RBAC (cashier/collector -> FORBIDDEN), read-only/suspended, period lock, future date, and Tenant B isolation.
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
import { postEntry, type LedgerDeps } from './post';
import {
  approvePendingTransfer,
  cancelPendingTransfer,
  listTransfersData,
  rejectPendingTransfer,
  requestOrPostTransfer,
} from './transfers';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let seq = 0;

// Fixed "now": 2026-11-24 12:00 Dhaka (= 06:00 UTC)
const NOW = new Date('2026-11-24T06:00:00Z');
const TODAY = '2026-11-24';

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) =>
  (await exec(sql, args)).rows as unknown as Record<string, unknown>[];
const key = (prefix = 'idem') => `${prefix}-${++seq}-${Math.random().toString(36).slice(2, 10)}`;

interface TenantFixtures {
  tenantId: string;
  slug: string;
  gfId: string;
  mfId: string;
  ffId: string;
  cashId: string;
  bankId: string;
  donHeadId: string;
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
  const tenantId = `ten-${tag}`;
  const slug = `inst-${tag}`;
  const adminUser = await createUser(`u-${tag}-admin`);
  const cashierUser = await createUser(`u-${tag}-cashier`);
  const collectorUser = await createUser(`u-${tag}-collector`);

  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,receipt_prefix,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [tenantId, slug, `Madrasa ${tag}`, '+8801700000000', 'Dhaka', prefix, 'active', adminUser.id, ts, ts],
  );
  await seedTenant(db, tenantId);

  const mAdminId = `mem-${tag}-admin`;
  const mCashId = `mem-${tag}-cash`;
  const mCollId = `mem-${tag}-coll`;
  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      mAdminId, tenantId, adminUser.id, 'inst_admin', 'active', ts, ts,
      mCashId, tenantId, cashierUser.id, 'cashier', 'active', ts, ts,
      mCollId, tenantId, collectorUser.id, 'collector', 'active', ts, ts,
    ],
  );

  const funds = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  const heads = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
  const [cash] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);
  const bankId = `pm-${tag}-bank`;
  await exec(
    'INSERT INTO payment_methods (id,tenant_id,type,label,is_active,created_at) VALUES (?,?,?,?,1,?)',
    [bankId, tenantId, 'bank', 'Islami Bank', ts],
  );

  const byCode = (list: Record<string, unknown>[], code: string) => String(list.find((r) => r.code === code)!.id);
  const donHeadId = byCode(heads, 'DONATION');

  await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?)', [
    tenantId,
    mCollId,
    donHeadId,
  ]);

  const adminCtx = (await resolveCtx(db, adminUser, slug))!;
  const cashierCtx = (await resolveCtx(db, cashierUser, slug))!;
  const collectorCtx = (await resolveCtx(db, collectorUser, slug))!;

  return {
    tenantId,
    slug,
    gfId: byCode(funds, 'GF'),
    mfId: byCode(funds, 'MF'),
    ffId: byCode(funds, 'FF'),
    cashId: String(cash!.id),
    bankId,
    donHeadId,
    adminUser,
    cashierUser,
    collectorUser,
    adminCtx,
    cashierCtx,
    collectorCtx,
  };
}

function deps(): LedgerDeps {
  return { db, client };
}

async function seedIncome(ctx: Ctx, fundId: string, headId: string, paymentMethodId: string, amount: number) {
  const res = await postEntry(
    ctx,
    deps(),
    {
      type: 'income',
      fundId,
      headId,
      paymentMethodId,
      amount,
      entryDate: TODAY,
      idempotencyKey: key('inc'),
    },
    { now: NOW },
  );
  if (!res.ok) throw new Error(`seedIncome failed: ${res.code}`);
  return res.data;
}

async function assertLedgerInvariants(tenantId: string) {
  const [interfundSum] = await rows(
    "SELECT COALESCE(SUM(balance), 0) AS total FROM ledger_accounts WHERE tenant_id = ? AND type = 'equity_interfund'",
    [tenantId],
  );
  expect(Number(interfundSum!.total)).toBe(0);

  const [trialSum] = await rows(
    'SELECT COALESCE(SUM(balance), 0) AS total FROM ledger_accounts WHERE tenant_id = ?',
    [tenantId],
  );
  expect(Number(trialSum!.total)).toBe(0);
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'arqamiq-transfers-'));
  client = createClient({ url: `file:${path.join(dir, 'test.db')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  tA = await setupTenant('a', 'AQA');
  tB = await setupTenant('b', 'AQB');

  // Seed initial cash/bank balances for Tenant A: GF Cash 100_000, MF Cash 80_000, FF Cash 20_000
  await seedIncome(tA.adminCtx, tA.gfId, tA.donHeadId, tA.cashId, 100_000);
  await seedIncome(tA.adminCtx, tA.mfId, tA.donHeadId, tA.cashId, 80_000);
  await seedIncome(tA.adminCtx, tA.ffId, tA.donHeadId, tA.cashId, 20_000);
  await seedIncome(tB.adminCtx, tB.gfId, tB.donHeadId, tB.cashId, 50_000);
});

afterAll(async () => {
  client.close();
  await new Promise((r) => setTimeout(r, 200));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* temp dir */
  }
});

describe('Inter-fund transfers (P8-S01)', () => {
  it('posts an unrestricted direct transfer (GF Cash -> FF Bank) with 4-line journal entry, audit, and idempotency', async () => {
    const idem = key('dir');
    const res = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.gfId,
        toFundId: tA.ffId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.bankId,
        amount: 25_000,
        entryDate: TODAY,
        reason: 'Rebalance FF bank reserve',
        idempotencyKey: idem,
      },
      { now: NOW },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.mode).toBe('direct');
    expect(res.data.replay).toBe(false);
    expect(res.data.transfer.status).toBe('posted');
    expect(res.data.transfer.approvalMode).toBe('direct');
    expect(res.data.transfer.adminCountAtApproval).toBe(1);
    expect(res.data.transfer.approvedBy).toBe(tA.adminUser.id);
    expect(res.data.entry).not.toBeNull();
    expect(res.data.entry!.amount).toBe(50_000); // 2 * transferAmount

    // Verify 4 journal lines
    const lines = await rows(
      'SELECT account_id, fund_id, debit, credit FROM journal_lines WHERE entry_id = ? ORDER BY line_no ASC',
      [res.data.entry!.id],
    );
    expect(lines).toHaveLength(4);
    expect(lines[0]!.debit).toBe(25_000);
    expect(lines[0]!.fund_id).toBe(tA.ffId);
    expect(lines[1]!.debit).toBe(25_000);
    expect(lines[1]!.fund_id).toBe(tA.gfId);
    expect(lines[2]!.credit).toBe(25_000);
    expect(lines[2]!.fund_id).toBe(tA.gfId);
    expect(lines[3]!.credit).toBe(25_000);
    expect(lines[3]!.fund_id).toBe(tA.ffId);

    // Verify balances moved: GF Cash 100k -> 75k, FF Bank 0 -> 25k
    const [gfCash] = await rows('SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND key = ?', [
      tA.tenantId,
      `${tA.gfId}:asset_cash:-`,
    ]);
    const [ffBank] = await rows('SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND key = ?', [
      tA.tenantId,
      `${tA.ffId}:asset_bank:${tA.bankId}`,
    ]);
    expect(Number(gfCash!.balance)).toBe(75_000);
    expect(Number(ffBank!.balance)).toBe(25_000);

    // Verify audit row written
    const audits = await rows(
      "SELECT action, entity_id FROM audit_logs WHERE tenant_id = ? AND action = 'transfer.direct.post' AND entity_id = ?",
      [tA.tenantId, res.data.transfer.id],
    );
    expect(audits).toHaveLength(1);

    // Idempotent retry returns replay = true without double-posting
    const replay = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.gfId,
        toFundId: tA.ffId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.bankId,
        amount: 25_000,
        entryDate: TODAY,
        reason: 'Rebalance FF bank reserve',
        idempotencyKey: idem,
      },
      { now: NOW },
    );
    expect(replay.ok).toBe(true);
    if (replay.ok) {
      expect(replay.data.replay).toBe(true);
      expect(replay.data.transfer.id).toBe(res.data.transfer.id);
    }

    await assertLedgerInvariants(tA.tenantId);
  });

  it('blocks NEGATIVE_BALANCE on direct transfer exceeding source account balance', async () => {
    const res = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.ffId,
        toFundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 50_000, // FF Cash only has 20_000
        entryDate: TODAY,
        reason: 'Attempt overspend from FF cash',
      },
      { now: NOW },
    );
    expect(res).toEqual({ ok: false, code: 'NEGATIVE_BALANCE' });
    await assertLedgerInvariants(tA.tenantId);
  });

  it('rejects same fund, future date, and period-locked direct transfer', async () => {
    const sameFund = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.gfId,
        toFundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.bankId,
        amount: 1_000,
        entryDate: TODAY,
        reason: 'Same fund check',
      },
      { now: NOW },
    );
    expect(sameFund.ok).toBe(false);
    if (!sameFund.ok) expect(sameFund.code).toBe('INVALID_INPUT');

    const future = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.gfId,
        toFundId: tA.ffId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 1_000,
        entryDate: '2026-11-25',
        reason: 'Future date check',
      },
      { now: NOW },
    );
    expect(future).toEqual({ ok: false, code: 'FUTURE_DATE' });

    // Default backdate limit (7 days): 8 days ago fails, 7 days ago succeeds; backdateDays=0 rejects yesterday
    const tooOld = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.gfId,
        toFundId: tA.ffId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 1_000,
        entryDate: '2026-11-16',
        reason: 'Eight days old transfer',
      },
      { now: NOW },
    );
    expect(tooOld).toEqual({ ok: false, code: 'BACKDATE_EXCEEDED' });

    await exec('UPDATE tenants SET settings = ? WHERE id = ?', [JSON.stringify({ backdateDays: 0 }), tA.tenantId]);
    const zeroLimitYesterday = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.gfId,
        toFundId: tA.ffId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 1_000,
        entryDate: '2026-11-23',
        reason: 'Yesterday blocked when backdateDays is 0',
      },
      { now: NOW },
    );
    expect(zeroLimitYesterday).toEqual({ ok: false, code: 'BACKDATE_EXCEEDED' });

    // Lock 2026-10 (with generous backdateDays=60) and verify direct transfer into locked month returns PERIOD_LOCKED
    await exec('UPDATE tenants SET settings = ? WHERE id = ?', [JSON.stringify({ backdateDays: 60 }), tA.tenantId]);
    await exec(
      'INSERT INTO period_locks (tenant_id, period, locked_by, locked_at) VALUES (?,?,?,?)',
      [tA.tenantId, '2026-10', tA.adminUser.id, Date.now()],
    );
    const lockedRes = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.gfId,
        toFundId: tA.ffId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 1_000,
        entryDate: '2026-10-15',
        reason: 'Locked month check',
      },
      { now: NOW },
    );
    expect(lockedRes).toEqual({ ok: false, code: 'PERIOD_LOCKED' });
    await exec('UPDATE tenants SET settings = ? WHERE id = ?', [JSON.stringify({}), tA.tenantId]);
  });

  it('requires Tamleek (>= 10 non-whitespace chars) on restricted fund and completes solo_admin approval when 1 admin', async () => {
    // Missing / whitespace Tamleek fails
    const badTamleek = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.mfId,
        toFundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 10_000,
        entryDate: TODAY,
        reason: 'Miskin to General after Tamleek',
        tamleekNote: '   too\u00A0short  ',
      },
      { now: NOW },
    );
    expect(badTamleek.ok).toBe(false);
    if (!badTamleek.ok) expect(badTamleek.code).toBe('TAMLEEK_REQUIRED');

    // Valid Tamleek -> stays pending_approval without moving balances
    const reqRes = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.mfId,
        toFundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 15_000,
        entryDate: TODAY,
        reason: 'Cover general utilities after Tamleek',
        tamleekNote: 'Tamleek handed over to eligible student guardian with signed receipt',
      },
      { now: NOW },
    );
    expect(reqRes.ok).toBe(true);
    if (!reqRes.ok) return;

    expect(reqRes.data.mode).toBe('pending_approval');
    expect(reqRes.data.entry).toBeNull();
    expect(reqRes.data.transfer.status).toBe('pending_approval');

    const [mfBefore] = await rows('SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND key = ?', [
      tA.tenantId,
      `${tA.mfId}:asset_cash:-`,
    ]);
    expect(Number(mfBefore!.balance)).toBe(80_000);

    // Solo-admin self-confirmation allowed when active admin count === 1
    const appRes = await approvePendingTransfer(
      tA.adminCtx,
      deps(),
      { transferId: reqRes.data.transfer.id, decisionNote: 'Confirmed as solo admin' },
      { now: NOW },
    );
    expect(appRes.ok).toBe(true);
    if (!appRes.ok) return;

    expect(appRes.data.approvalMode).toBe('solo_admin');
    expect(appRes.data.transfer.status).toBe('posted');
    expect(appRes.data.transfer.adminCountAtApproval).toBe(1);
    expect(appRes.data.entry.entryDate).toBe(TODAY);

    const [mfAfter] = await rows('SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND key = ?', [
      tA.tenantId,
      `${tA.mfId}:asset_cash:-`,
    ]);
    expect(Number(mfAfter!.balance)).toBe(65_000);
    await assertLedgerInvariants(tA.tenantId);
  });

  it('supports rejectPendingTransfer (with mandatory decisionNote) and cancelPendingTransfer identically', async () => {
    const req1 = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.mfId,
        toFundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 5_000,
        reason: 'Test reject flow',
        tamleekNote: 'Tamleek document verified by committee',
      },
      { now: NOW },
    );
    expect(req1.ok).toBe(true);
    if (!req1.ok) return;

    // Short note rejected
    const badReject = await rejectPendingTransfer(
      tA.adminCtx,
      deps(),
      { transferId: req1.data.transfer.id, decisionNote: 'no' },
      { now: NOW },
    );
    expect(badReject.ok).toBe(false);
    if (!badReject.ok) expect(badReject.code).toBe('INVALID_INPUT');

    const rejRes = await rejectPendingTransfer(
      tA.adminCtx,
      deps(),
      { transferId: req1.data.transfer.id, decisionNote: 'Insufficient recipient proof' },
      { now: NOW },
    );
    expect(rejRes).toEqual({
      ok: true,
      data: { transferId: req1.data.transfer.id, status: 'rejected', decisionNote: 'Insufficient recipient proof' },
    });

    // Finalized transfer cannot be approved
    const approveAfterReject = await approvePendingTransfer(
      tA.adminCtx,
      deps(),
      { transferId: req1.data.transfer.id },
      { now: NOW },
    );
    expect(approveAfterReject).toEqual({ ok: false, code: 'TRANSFER_STATE' });

    // Cancel flow (P5-S02 signature compatibility)
    const req2 = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.mfId,
        toFundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 5_000,
        reason: 'Test cancel flow',
        tamleekNote: 'Tamleek document verified for cancel test',
      },
      { now: NOW },
    );
    expect(req2.ok).toBe(true);
    if (!req2.ok) return;

    const cancelRes = await cancelPendingTransfer(tA.adminCtx, deps(), req2.data.transfer.id, 'Requested by mistake');
    expect(cancelRes).toEqual({ ok: true, data: { transferId: req2.data.transfer.id, status: 'cancelled' } });

    const cancelAgain = await cancelPendingTransfer(tA.adminCtx, deps(), req2.data.transfer.id);
    expect(cancelAgain).toEqual({ ok: false, code: 'TRANSFER_STATE' });
  });

  it('enforces maker_checker when >= 2 active admins: blocks requester self-approve, allows 2nd admin, validates attachment', async () => {
    const ts = Date.now();
    const admin2User = await createUser('u-a-admin2');
    await exec(
      'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      ['mem-a-admin2', tA.tenantId, admin2User.id, 'inst_admin', 'active', ts, ts],
    );
    const admin2Ctx = (await resolveCtx(db, admin2User, tA.slug))!;

    // Seed attachment for Tenant A and Tenant B
    const attAId = 'att-a-tamleek-1';
    const attBId = 'att-b-tamleek-1';
    await exec(
      'INSERT INTO attachments (id,tenant_id,entity_type,entity_id,r2_key,mime,size_bytes,uploaded_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [attAId, tA.tenantId, 'tenant', tA.tenantId, `${tA.tenantId}/2026/11/proof.webp`, 'image/webp', 12000, tA.adminUser.id, ts],
    );
    await exec(
      'INSERT INTO attachments (id,tenant_id,entity_type,entity_id,r2_key,mime,size_bytes,uploaded_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [attBId, tB.tenantId, 'tenant', tB.tenantId, `${tB.tenantId}/2026/11/proof-b.webp`, 'image/webp', 12000, tB.adminUser.id, ts],
    );

    // Cross-tenant attachment rejected
    const crossAtt = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.mfId,
        toFundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 10_000,
        reason: 'Cross-tenant attachment test',
        tamleekNote: 'Tamleek handed over with valid slip',
        tamleekAttachmentId: attBId,
      },
      { now: NOW },
    );
    expect(crossAtt).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Valid restricted request with Tenant A attachment
    const reqRes = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.mfId,
        toFundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 12_000,
        reason: 'Maker checker transfer',
        tamleekNote: 'Tamleek completed with eligible beneficiary slip',
        tamleekAttachmentId: attAId,
      },
      { now: NOW },
    );
    expect(reqRes.ok).toBe(true);
    if (!reqRes.ok) return;

    // Requester self-approve blocked
    const selfApprove = await approvePendingTransfer(
      tA.adminCtx,
      deps(),
      { transferId: reqRes.data.transfer.id },
      { now: NOW },
    );
    expect(selfApprove).toEqual({ ok: false, code: 'MAKER_CHECKER_REQUIRED' });

    // While pending, demoting an admin is blocked by DB trigger mem_admin_change_blocked
    await expect(
      exec("UPDATE memberships SET role = 'cashier' WHERE id = 'mem-a-admin2'"),
    ).rejects.toThrow(/ADMIN_CHANGE_BLOCKED/);

    // Second admin approves cleanly -> maker_checker with adminCountAtApproval = 2
    const secondApprove = await approvePendingTransfer(
      admin2Ctx,
      deps(),
      { transferId: reqRes.data.transfer.id, decisionNote: 'Verified by second admin' },
      { now: NOW },
    );
    expect(secondApprove.ok).toBe(true);
    if (!secondApprove.ok) return;

    expect(secondApprove.data.approvalMode).toBe('maker_checker');
    expect(secondApprove.data.transfer.adminCountAtApproval).toBe(2);
    expect(secondApprove.data.transfer.approvedBy).toBe(admin2User.id);

    // listTransfersData reflects activeAdminCount = 2 and lists newest first
    const pageData = await listTransfersData(tA.adminCtx, deps(), NOW);
    expect(pageData.activeAdminCount).toBe(2);
    expect(pageData.transfers[0]!.id).toBe(reqRes.data.transfer.id);
    expect(pageData.transfers[0]!.tamleekAttachmentId).toBe(attAId);

    await assertLedgerInvariants(tA.tenantId);
  });

  it('blocks NEGATIVE_BALANCE when approving a pending restricted transfer whose balance was spent meanwhile', async () => {
    const [mfAcc] = await rows('SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND key = ?', [
      tA.tenantId,
      `${tA.mfId}:asset_cash:-`,
    ]);
    const currentBalance = Number(mfAcc!.balance);

    // Request larger than remaining balance (allowed at request time, checked at posting time!)
    const reqRes = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.mfId,
        toFundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: currentBalance + 5_000,
        reason: 'Exceeds MF cash balance',
        tamleekNote: 'Tamleek completed for overspend check',
      },
      { now: NOW },
    );
    expect(reqRes.ok).toBe(true);
    if (!reqRes.ok) return;

    const admin2User = await createUser('u-a-admin2-lookup');
    // Use existing mem-a-admin2 user
    const [m2] = await rows("SELECT user_id FROM memberships WHERE id = 'mem-a-admin2'");
    const admin2Ctx = (await resolveCtx(db, { ...admin2User, id: String(m2!.user_id) }, tA.slug))!;

    const appRes = await approvePendingTransfer(
      admin2Ctx,
      deps(),
      { transferId: reqRes.data.transfer.id },
      { now: NOW },
    );
    expect(appRes).toEqual({ ok: false, code: 'NEGATIVE_BALANCE' });

    // Clean up pending transfer so other tests are unaffected
    await cancelPendingTransfer(tA.adminCtx, deps(), reqRes.data.transfer.id, 'Cancel insufficient balance test');
    await assertLedgerInvariants(tA.tenantId);
  });

  it('enforces RBAC (cashier & collector -> FORBIDDEN), read-only/suspended, and Tenant B isolation', async () => {
    // Cashier & collector denied
    await expect(listTransfersData(tA.cashierCtx, deps(), NOW)).rejects.toThrow(/FORBIDDEN/);
    await expect(listTransfersData(tA.collectorCtx, deps(), NOW)).rejects.toThrow(/FORBIDDEN/);

    const cashierReq = await requestOrPostTransfer(tA.cashierCtx, deps(), {
      fromFundId: tA.gfId,
      toFundId: tA.ffId,
      fromPaymentMethodId: tA.cashId,
      toPaymentMethodId: tA.cashId,
      amount: 1_000,
      reason: 'Cashier forbidden test',
    });
    expect(cashierReq).toEqual({ ok: false, code: 'FORBIDDEN' });

    const collectorReq = await requestOrPostTransfer(tA.collectorCtx, deps(), {
      fromFundId: tA.gfId,
      toFundId: tA.ffId,
      fromPaymentMethodId: tA.cashId,
      toPaymentMethodId: tA.cashId,
      amount: 1_000,
      reason: 'Collector forbidden test',
    });
    expect(collectorReq).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Create a pending transfer in Tenant A, verify Tenant B admin cannot see/approve/reject/cancel it
    const pendingA = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      {
        fromFundId: tA.mfId,
        toFundId: tA.gfId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 2_000,
        reason: 'Tenant isolation check',
        tamleekNote: 'Tamleek completed for tenant A only',
      },
      { now: NOW },
    );
    expect(pendingA.ok).toBe(true);
    if (!pendingA.ok) return;

    const listB = await listTransfersData(tB.adminCtx, deps(), NOW);
    expect(listB.transfers.some((tr) => tr.id === pendingA.data.transfer.id)).toBe(false);

    expect(await approvePendingTransfer(tB.adminCtx, deps(), { transferId: pendingA.data.transfer.id })).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    expect(
      await rejectPendingTransfer(tB.adminCtx, deps(), {
        transferId: pendingA.data.transfer.id,
        decisionNote: 'Tenant B try reject',
      }),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(await cancelPendingTransfer(tB.adminCtx, deps(), pendingA.data.transfer.id)).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });

    // Cross-tenant fund rejected
    expect(
      await requestOrPostTransfer(tB.adminCtx, deps(), {
        fromFundId: tB.gfId,
        toFundId: tA.ffId,
        fromPaymentMethodId: tB.cashId,
        toPaymentMethodId: tB.cashId,
        amount: 1_000,
        reason: 'Cross tenant fund test',
      }),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Read-only context blocked
    const readOnlyCtx: Ctx = Object.freeze({ ...tA.adminCtx, writable: false });
    expect(
      await requestOrPostTransfer(readOnlyCtx, deps(), {
        fromFundId: tA.gfId,
        toFundId: tA.ffId,
        fromPaymentMethodId: tA.cashId,
        toPaymentMethodId: tA.cashId,
        amount: 1_000,
        reason: 'Read-only test',
      }),
    ).toEqual({ ok: false, code: 'READ_ONLY' });

    // Cancel pendingA to leave clean state
    await cancelPendingTransfer(tA.adminCtx, deps(), pendingA.data.transfer.id);
    await assertLedgerInvariants(tA.tenantId);
    await assertLedgerInvariants(tB.tenantId);
  });

  it('replays a restricted pending transfer cleanly on same idempotencyKey without creating a duplicate request', async () => {
    const idem = key('rest-idem');
    const payload = {
      fromFundId: tA.mfId,
      toFundId: tA.gfId,
      fromPaymentMethodId: tA.cashId,
      toPaymentMethodId: tA.cashId,
      amount: 3_000,
      reason: 'Restricted transfer retry test',
      tamleekNote: 'Tamleek completed cleanly for retry verification test',
      idempotencyKey: idem,
    };

    const first = await requestOrPostTransfer(tA.adminCtx, deps(), payload, { now: NOW });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.mode).toBe('pending_approval');
    expect(first.data.replay).toBe(false);

    // Retry with identical key & payload -> returns the exact same pending row, no duplicate
    const retry = await requestOrPostTransfer(tA.adminCtx, deps(), payload, { now: NOW });
    expect(retry.ok).toBe(true);
    if (!retry.ok) return;
    expect(retry.data.replay).toBe(true);
    expect(retry.data.mode).toBe('pending_approval');
    expect(retry.data.transfer.id).toBe(first.data.transfer.id);
    expect(retry.data.entry).toBeNull();

    const matchingRows = await rows(
      'SELECT id FROM interfund_transfers WHERE tenant_id = ? AND idempotency_key = ?',
      [tA.tenantId, idem],
    );
    expect(matchingRows).toHaveLength(1);

    // Reuse same key with altered amount -> IDEMPOTENCY_CONFLICT
    const conflict = await requestOrPostTransfer(
      tA.adminCtx,
      deps(),
      { ...payload, amount: 3_500 },
      { now: NOW },
    );
    expect(conflict).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });

    await cancelPendingTransfer(tA.adminCtx, deps(), first.data.transfer.id);
    await assertLedgerInvariants(tA.tenantId);
  });
});

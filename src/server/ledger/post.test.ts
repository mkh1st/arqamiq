/**
 * postEntry() integration suite against a real migrated SQLite file with all triggers applied.
 * Covers: income & expense recipes, auto-created accounts, Dhaka date & backdate rules,
 * idempotency + creator privacy + concurrency, gapless receipt rollback, RBAC & collector scope,
 * tenant isolation, suspended/read-only/impersonation modes, and beginWrite() INSERT OR REPLACE defense.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { createUploadPresign } from '@/server/uploads/service';
import { postEntry, type LedgerDeps } from './post';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let seq = 0;

// Fixed "now": 2026-11-24 12:00 Dhaka (= 06:00 UTC)
const NOW = new Date('2026-11-24T06:00:00Z');
const TODAY = '2026-11-24';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];
const key = (prefix = 'idem') => `${prefix}-${++seq}-${Math.random().toString(36).slice(2, 10)}`;

interface TenantFixtures {
  tenantId: string;
  slug: string;
  gfId: string;
  mfId: string;
  ffId: string;
  cashId: string;
  bankId: string;
  bkashId: string;
  donHeadId: string;
  officeHeadId: string;
  foodHeadId: string;
  salaryHeadId: string;
  systemGainHeadId: string;
  zakatSubtypeId: string;
  admissionSubtypeId: string;
  donorId: string;
  adminUser: CtxUser;
  cashierUser: CtxUser;
  collectorUser: CtxUser;
  adminCtx: Ctx;
  cashierCtx: Ctx;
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
  const bkashId = `pm-${tag}-bkash`;
  await exec(
    'INSERT INTO payment_methods (id,tenant_id,type,label,is_active,created_at) VALUES (?,?,?,?,1,?),(?,?,?,?,1,?)',
    [bankId, tenantId, 'bank', 'Islami Bank', ts, bkashId, tenantId, 'bkash', 'bKash Merchant', ts],
  );

  const byCode = (list: Record<string, unknown>[], code: string) => String(list.find((r) => r.code === code)!.id);
  const donHeadId = byCode(heads, 'DONATION');
  const officeHeadId = byCode(heads, 'OFFICE_INCOME');
  const foodHeadId = byCode(heads, 'FOOD');
  const salaryHeadId = byCode(heads, 'SALARY');
  const systemGainHeadId = byCode(heads, 'GOODS_GAIN');

  // Collector scope: DONATION only
  await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?)', [tenantId, mCollId, donHeadId]);

  const subtypes = await rows('SELECT id, code FROM head_subtypes WHERE tenant_id = ?', [tenantId]);
  const zakatSubtypeId = byCode(subtypes, 'ZAKAT');
  const admissionSubtypeId = byCode(subtypes, 'ADMISSION_FEE');

  const donorId = `don-${tag}-1`;
  await exec(
    'INSERT INTO donors (id,tenant_id,donor_code,name,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,1,?,?,?)',
    [donorId, tenantId, `D${tag.toUpperCase()}1234`, 'Haji Karim', adminUser.id, ts, ts],
  );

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
    bkashId,
    donHeadId,
    officeHeadId,
    foodHeadId,
    salaryHeadId,
    systemGainHeadId,
    zakatSubtypeId,
    admissionSubtypeId,
    donorId,
    adminUser,
    cashierUser,
    collectorUser,
    adminCtx,
    cashierCtx,
    collectorCtx,
  };
}

const deps = (c: Client = client): LedgerDeps => ({ db, client: c });

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-ledger-'));
  client = createClient({ url: `file:${path.join(dir, 'l.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  tA = await setupTenant('a', 'AM');
  tB = await setupTenant('b', 'BM');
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

describe('income & expense recipes, auto-accounts, Dhaka dates, receipts, audit', () => {
  it('posts cash income: auto-creates accounts, updates balances, keeps trial balance 0, issues gapless receipt, writes audit', async () => {
    const res = await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        subtypeId: tA.zakatSubtypeId,
        donorId: tA.donorId,
        paymentMethodId: tA.cashId,
        amount: 150_000,
        memo: 'মাসিক দান',
        idempotencyKey: key('inc1'),
      },
      { now: NOW, ipAddress: '10.1.2.3', userAgent: 'vitest' },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.replay).toBe(false);
    expect(res.data.entry.status).toBe('posted');
    expect(res.data.entry.entryDate).toBe(TODAY);
    expect(res.data.entry.fiscalYear).toBe(2026);
    expect(res.data.entry.amount).toBe(150_000);
    expect(res.data.entry.donorId).toBe(tA.donorId);

    const receipt = res.data.receipt!;
    expect(receipt).not.toBeNull();
    expect(receipt.receiptNo).toBe('AM-2026-000001');
    expect(receipt.seq).toBe(1);
    expect(receipt.year).toBe(2026);
    expect(receipt.donorId).toBe(tA.donorId);
    expect(receipt.shareToken).toMatch(/^[A-Za-z0-9_-]{24,}$/);
    expect(receipt.shareToken).not.toContain(res.data.entry.id);
    expect(receipt.shareToken).not.toContain(tA.tenantId);

    const accs = await rows('SELECT key, type, balance, payment_method_id FROM ledger_accounts WHERE tenant_id = ? ORDER BY key', [tA.tenantId]);
    expect(accs).toEqual([
      { key: `${tA.gfId}:asset_cash:-`, type: 'asset_cash', balance: 150_000, payment_method_id: null },
      { key: `${tA.gfId}:income:${tA.donHeadId}`, type: 'income', balance: -150_000, payment_method_id: null },
    ]);
    const tb = accs.reduce((sum, a) => sum + Number(a.balance), 0);
    expect(tb).toBe(0);

    const lines = await rows('SELECT line_no, debit, credit, fund_id, head_id FROM journal_lines WHERE entry_id = ? ORDER BY line_no', [res.data.entry.id]);
    expect(lines).toEqual([
      { line_no: 1, debit: 150_000, credit: 0, fund_id: tA.gfId, head_id: null },
      { line_no: 2, debit: 0, credit: 150_000, fund_id: tA.gfId, head_id: tA.donHeadId },
    ]);

    const audits = await rows("SELECT * FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'entry.post'", [tA.tenantId, res.data.entry.id]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_user_id: tA.adminUser.id,
      effective_user_id: tA.adminUser.id,
      entity_type: 'journal_entry',
      ip_address: '10.1.2.3',
      user_agent: 'vitest',
    });
    expect(String(audits[0]!.after)).not.toContain(receipt.shareToken);
  });

  it('reuses accounts on second income and increments receipt seq; bank and bkash create separate liquid accounts', async () => {
    const r2 = await postEntry(
      tA.cashierCtx,
      deps(),
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 50_000,
        payerName: 'Walk-in Donor',
        idempotencyKey: key('inc2'),
      },
      { now: NOW },
    );
    expect(r2.ok && r2.data.receipt?.receiptNo).toBe('AM-2026-000002');

    const rBank = await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.bankId,
        amount: 25_000,
        idempotencyKey: key('bank'),
      },
      { now: NOW },
    );
    const rBkash = await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.bkashId,
        amount: 15_000,
        idempotencyKey: key('bkash'),
      },
      { now: NOW },
    );
    expect(rBank.ok && rBkash.ok).toBe(true);

    const bankAcc = await rows('SELECT type, payment_method_id, balance FROM ledger_accounts WHERE tenant_id = ? AND key = ?', [
      tA.tenantId,
      `${tA.gfId}:asset_bank:${tA.bankId}`,
    ]);
    const bkashAcc = await rows('SELECT type, payment_method_id, balance FROM ledger_accounts WHERE tenant_id = ? AND key = ?', [
      tA.tenantId,
      `${tA.gfId}:asset_mobile:${tA.bkashId}`,
    ]);
    expect(bankAcc[0]).toEqual({ type: 'asset_bank', payment_method_id: tA.bankId, balance: 25_000 });
    expect(bkashAcc[0]).toEqual({ type: 'asset_mobile', payment_method_id: tA.bkashId, balance: 15_000 });
  });

  it('uses Asia/Dhaka date at 20:00 UTC and maintains separate receipt sequences per year', async () => {
    const utcEvening = new Date('2026-11-24T20:00:00Z'); // already 2026-11-25 02:00 in Dhaka
    const r = await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 10_000,
        idempotencyKey: key('dhaka'),
      },
      { now: utcEvening },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.entry.entryDate).toBe('2026-11-25');
    expect(r.data.entry.fiscalYear).toBe(2026);

    const nextYear = new Date('2027-01-05T06:00:00Z');
    const r2027 = await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 10_000,
        idempotencyKey: key('y2027'),
      },
      { now: nextYear },
    );
    expect(r2027.ok).toBe(true);
    if (!r2027.ok) return;
    expect(r2027.data.receipt?.receiptNo).toBe('AM-2027-000001');
  });

  it('enforces backdateDays (7 allowed, 8 rejected) and rejects future dates', async () => {
    const okBack = await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 1000,
        entryDate: '2026-11-17', // 7 days back from 2026-11-24
        idempotencyKey: key('bd7'),
      },
      { now: NOW },
    );
    expect(okBack.ok).toBe(true);

    const tooOld = await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 1000,
        entryDate: '2026-11-16', // 8 days back
        idempotencyKey: key('bd8'),
      },
      { now: NOW },
    );
    expect(tooOld).toEqual({ ok: false, code: 'BACKDATE_EXCEEDED' });

    const future = await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'income',
        fundId: tA.gfId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 1000,
        entryDate: '2026-11-25',
        idempotencyKey: key('fut'),
      },
      { now: NOW },
    );
    expect(future).toEqual({ ok: false, code: 'FUTURE_DATE' });
  });

  it('posts expense below threshold without voucher, requires voucher at/above threshold, and stores attachment row', async () => {
    const beforeSeq = (await rows("SELECT last_no FROM receipt_sequences WHERE tenant_id = ? AND year = 2026", [tA.tenantId]))[0]!.last_no;

    const smallExp = await postEntry(
      tA.cashierCtx,
      deps(),
      {
        type: 'expense',
        fundId: tA.gfId,
        headId: tA.foodHeadId,
        paymentMethodId: tA.cashId,
        amount: 50_000, // ৳500 < ৳1000 default
        idempotencyKey: key('expSmall'),
      },
      { now: NOW },
    );
    expect(smallExp.ok).toBe(true);
    if (!smallExp.ok) return;
    expect(smallExp.data.receipt).toBeNull();
    expect((await rows("SELECT last_no FROM receipt_sequences WHERE tenant_id = ? AND year = 2026", [tA.tenantId]))[0]!.last_no).toBe(beforeSeq);

    const missingVoucher = await postEntry(
      tA.cashierCtx,
      deps(),
      {
        type: 'expense',
        fundId: tA.gfId,
        headId: tA.foodHeadId,
        paymentMethodId: tA.cashId,
        amount: 100_000, // ৳1000 >= default threshold
        idempotencyKey: key('expNoV'),
      },
      { now: NOW },
    );
    expect(missingVoucher).toEqual({ ok: false, code: 'VOUCHER_REQUIRED' });

    const env = {
      R2_ACCOUNT_ID: 'local-fixture',
      R2_ACCESS_KEY_ID: 'fixture-access',
      R2_SECRET_ACCESS_KEY: 'fixture-secret',
      R2_BUCKET: 'fixture-vouchers',
    };
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const objectHead = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', objectHead);
    async function voucher(expenseEntryKey: string, sizeBytes: number) {
      const mime = 'image/webp' as const;
      const signed = await createUploadPresign(tA.cashierCtx, env, { mime, sizeBytes, expenseEntryKey }, NOW);
      if (!signed.ok) throw new Error('Voucher presign failed');
      expect(signed.data.headers['If-None-Match']).toBe('*');
      return { r2Key: signed.data.r2Key, mime, sizeBytes };
    }

    const unverified = await postEntry(tA.cashierCtx, deps(), {
      type: 'expense',
      fundId: tA.gfId,
      headId: tA.foodHeadId,
      paymentMethodId: tA.cashId,
      amount: 100_000,
      attachments: [{ r2Key: `${tA.tenantId}/2026/11/missing.webp`, mime: 'image/webp', sizeBytes: 1000 }],
      idempotencyKey: key('expUnverified'),
    }, { now: NOW });
    expect(unverified).toEqual({ ok: false, code: 'INVALID_ATTACHMENT' });

    const entryKey = key('expV');
    const attachment = await voucher(entryKey, 64_000);
    const submission = {
      type: 'expense',
      fundId: tA.gfId,
      headId: tA.foodHeadId,
      paymentMethodId: tA.cashId,
      amount: 100_000,
      attachments: [attachment],
      idempotencyKey: entryKey,
    };
    const secondAttachment = await voucher(entryKey, 13_000);
    expect(await postEntry(tA.cashierCtx, deps(), {
      ...submission, attachments: [attachment, secondAttachment],
    }, { now: NOW })).toEqual({ ok: false, code: 'INVALID_ATTACHMENT' });
    expect(await postEntry(tA.cashierCtx, deps(), { ...submission, idempotencyKey: key('otherExpense') }, { now: NOW }))
      .toEqual({ ok: false, code: 'INVALID_ATTACHMENT' });
    expect(objectHead).not.toHaveBeenCalled();
    const beforeAudit = await rows('SELECT COUNT(*) AS count FROM audit_logs WHERE tenant_id = ?', [tA.tenantId]);
    for (const response of [
      new Response(null, { status: 404 }),
      new Response(null, { headers: { 'content-type': 'image/webp', 'content-length': '63999' } }),
      new Response(null, { headers: { 'content-type': 'image/png', 'content-length': '64000' } }),
    ]) {
      objectHead.mockResolvedValueOnce(response);
      expect(await postEntry(tA.cashierCtx, deps(), submission, { now: NOW })).toEqual({ ok: false, code: 'INVALID_ATTACHMENT' });
    }
    expect(await rows('SELECT id FROM journal_entries WHERE tenant_id = ? AND idempotency_key = ?', [tA.tenantId, entryKey])).toEqual([]);
    expect(await rows('SELECT COUNT(*) AS count FROM audit_logs WHERE tenant_id = ?', [tA.tenantId])).toEqual(beforeAudit);
    objectHead.mockResolvedValueOnce(new Response(null, { headers: { 'content-type': 'image/webp', 'content-length': '64000' } }));
    const withVoucher = await postEntry(tA.cashierCtx, deps(), submission, { now: NOW });
    expect(withVoucher.ok).toBe(true);
    if (!withVoucher.ok) return;
    objectHead.mockClear();
    expect(await postEntry(tA.cashierCtx, deps(), submission, { now: NOW })).toEqual({
      ok: true, data: { ...withVoucher.data, replay: true },
    });
    expect(objectHead).not.toHaveBeenCalled();
    const att = await rows("SELECT * FROM attachments WHERE tenant_id = ? AND entity_id = ?", [tA.tenantId, withVoucher.data.entry.id]);
    expect(att).toHaveLength(1);
    expect(att[0]).toMatchObject({
      entity_type: 'journal_entry',
      uploaded_by: tA.cashierUser.id,
      size_bytes: 64_000,
    });

    // Custom tenant.settings.voucherRequiredAbove (৳500 = 50_000 poisha)
    await exec(`UPDATE tenants SET settings = '{"voucherRequiredAbove":50000}' WHERE id = ?`, [tA.tenantId]);
    try {
      const customDenied = await postEntry(
        tA.cashierCtx,
        deps(),
        {
          type: 'expense',
          fundId: tA.gfId,
          headId: tA.foodHeadId,
          paymentMethodId: tA.cashId,
          amount: 50_000,
          idempotencyKey: key('expCustomNoV'),
        },
        { now: NOW },
      );
      expect(customDenied).toEqual({ ok: false, code: 'VOUCHER_REQUIRED' });

      const customEntryKey = key('expCustomV');
      objectHead.mockResolvedValueOnce(new Response(null, { headers: { 'content-type': 'image/webp', 'content-length': '32000' } }));
      const customOk = await postEntry(
        tA.cashierCtx,
        deps(),
        {
          type: 'expense',
          fundId: tA.gfId,
          headId: tA.foodHeadId,
          paymentMethodId: tA.cashId,
          amount: 50_000,
          attachments: [await voucher(customEntryKey, 32_000)],
          idempotencyKey: customEntryKey,
        },
        { now: NOW },
      );
      expect(customOk.ok).toBe(true);
    } finally {
      await exec(`UPDATE tenants SET settings = '{}' WHERE id = ?`, [tA.tenantId]);
    }
  });

  it('blocks overspend with NEGATIVE_BALANCE, checks per-liquid-account, respects allowOverdraft, and serialises concurrent spends', async () => {
    // Bank account has ৳250 (25,000), Cash has more. Trying to spend ৳300 from Bank must fail even though Cash has money.
    const bankOver = await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'expense',
        fundId: tA.gfId,
        headId: tA.foodHeadId,
        paymentMethodId: tA.bankId,
        amount: 30_000,
        idempotencyKey: key('bankOver'),
      },
      { now: NOW },
    );
    expect(bankOver).toEqual({ ok: false, code: 'NEGATIVE_BALANCE' });

    // Fund FF has 0 cash; overspend without overdraft fails cleanly and leaves DB untouched
    const beforeEntries = (await rows('SELECT count(*) c FROM journal_entries WHERE tenant_id = ?', [tA.tenantId]))[0]!.c;
    const ffOver = await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'expense',
        fundId: tA.ffId,
        headId: tA.foodHeadId,
        paymentMethodId: tA.cashId,
        amount: 500,
        idempotencyKey: key('ffOver'),
      },
      { now: NOW },
    );
    expect(ffOver).toEqual({ ok: false, code: 'NEGATIVE_BALANCE' });
    expect((await rows('SELECT count(*) c FROM journal_entries WHERE tenant_id = ?', [tA.tenantId]))[0]!.c).toBe(beforeEntries);

    // Put ৳500 (50_000) into FF cash, then race two ৳500 expenses simultaneously: exactly 1 succeeds, 1 gets NEGATIVE_BALANCE
    await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'income',
        fundId: tA.ffId,
        headId: tA.donHeadId,
        paymentMethodId: tA.cashId,
        amount: 50_000,
        idempotencyKey: key('ffIn'),
      },
      { now: NOW },
    );
    const [r1, r2] = await Promise.all([
      postEntry(tA.adminCtx, deps(), { type: 'expense', fundId: tA.ffId, headId: tA.foodHeadId, paymentMethodId: tA.cashId, amount: 50_000, idempotencyKey: key('race1') }, { now: NOW }),
      postEntry(tA.cashierCtx, deps(), { type: 'expense', fundId: tA.ffId, headId: tA.foodHeadId, paymentMethodId: tA.cashId, amount: 50_000, idempotencyKey: key('race2') }, { now: NOW }),
    ]);
    const results = [r1, r2];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, code: 'NEGATIVE_BALANCE' }]);
    const ffCash = await rows('SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND key = ?', [tA.tenantId, `${tA.ffId}:asset_cash:-`]);
    expect(ffCash[0]!.balance).toBe(0);

    // Enable overdraft on MF and allow spending from empty MF
    await exec('UPDATE funds SET allow_overdraft = 1 WHERE id = ?', [tA.mfId]);
    const od = await postEntry(
      tA.adminCtx,
      deps(),
      {
        type: 'expense',
        fundId: tA.mfId,
        headId: tA.foodHeadId,
        paymentMethodId: tA.cashId,
        amount: 20_000,
        idempotencyKey: key('mfOd'),
      },
      { now: NOW },
    );
    expect(od.ok).toBe(true);
    await exec('UPDATE funds SET allow_overdraft = 0 WHERE id = ?', [tA.mfId]);
  });
});

describe('idempotency & gapless receipts', () => {
  it('retry returns identical entry & receipt (even after cash was drained), concurrent retry yields 1 entry, key is private to creator & tenant', async () => {
    const kInc = key('idemInc');
    const incPayload = {
      type: 'income' as const,
      fundId: tB.gfId,
      headId: tB.donHeadId,
      paymentMethodId: tB.cashId,
      amount: 80_000,
      idempotencyKey: kInc,
    };
    const first = await postEntry(tB.adminCtx, deps(), incPayload, { now: NOW });
    const replay = await postEntry(tB.adminCtx, deps(), incPayload, { now: NOW });
    expect(first.ok && replay.ok).toBe(true);
    if (!first.ok || !replay.ok) return;
    expect(first.data.replay).toBe(false);
    expect(replay.data.replay).toBe(true);
    expect(replay.data.entry.id).toBe(first.data.entry.id);
    expect(replay.data.receipt).toEqual(first.data.receipt);

    // Another user in the same tenant with the same key gets IDEMPOTENCY_CONFLICT (key is private)
    const stolenKey = await postEntry(tB.cashierCtx, deps(), incPayload, { now: NOW });
    expect(stolenKey).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });

    // Same user with mismatched payload gets IDEMPOTENCY_CONFLICT
    const mismatch = await postEntry(tB.adminCtx, deps(), { ...incPayload, amount: 90_000 }, { now: NOW });
    expect(mismatch).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });

    // Tenant A can independently use the exact same idempotencyKey
    const tenantASameKey = await postEntry(
      tA.adminCtx,
      deps(),
      { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, paymentMethodId: tA.cashId, amount: 80_000, idempotencyKey: kInc },
      { now: NOW },
    );
    expect(tenantASameKey.ok).toBe(true);

    // Expense that drains cash to 0 can still be idempotently replayed without NEGATIVE_BALANCE
    const kExp = key('idemExp');
    const expPayload = {
      type: 'expense' as const,
      fundId: tB.gfId,
      headId: tB.foodHeadId,
      paymentMethodId: tB.cashId,
      amount: 80_000,
      idempotencyKey: kExp,
    };
    const e1 = await postEntry(tB.adminCtx, deps(), expPayload, { now: NOW });
    const e2 = await postEntry(tB.adminCtx, deps(), expPayload, { now: NOW });
    expect(e1.ok && e2.ok).toBe(true);
    if (!e1.ok || !e2.ok) return;
    expect(e1.data.replay).toBe(false);
    expect(e2.data.replay).toBe(true);
    expect(e2.data.entry.id).toBe(e1.data.entry.id);

    // Two simultaneous posts with one key -> 1 entry, 1 receipt, 1 audit row
    const kRace = key('idemRace');
    const racePayload = {
      type: 'income' as const,
      fundId: tB.gfId,
      headId: tB.donHeadId,
      paymentMethodId: tB.cashId,
      amount: 40_000,
      idempotencyKey: kRace,
    };
    const [p1, p2] = await Promise.all([
      postEntry(tB.adminCtx, deps(), racePayload, { now: NOW }),
      postEntry(tB.adminCtx, deps(), racePayload, { now: NOW }),
    ]);
    expect(p1.ok && p2.ok).toBe(true);
    if (!p1.ok || !p2.ok) return;
    expect(p1.data.entry.id).toBe(p2.data.entry.id);
    expect(p1.data.receipt?.receiptNo).toBe(p2.data.receipt?.receiptNo);
    expect([p1.data.replay, p2.data.replay].sort()).toEqual([false, true]);
    expect((await rows('SELECT id FROM journal_entries WHERE tenant_id = ? AND idempotency_key = ?', [tB.tenantId, kRace]))).toHaveLength(1);
    expect((await rows('SELECT id FROM receipts WHERE entry_id = ?', [p1.data.entry.id]))).toHaveLength(1);
  });

  it('leaves zero receipt-number gap when a failure occurs AFTER nextReceiptSeq (audit rollback)', async () => {
    const seqBefore = Number((await rows("SELECT last_no FROM receipt_sequences WHERE tenant_id = ? AND year = 2026", [tB.tenantId]))[0]!.last_no);

    await exec("CREATE TRIGGER zz_fail_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'boom'); END");
    try {
      const failed = await postEntry(
        tB.adminCtx,
        deps(),
        { type: 'income', fundId: tB.gfId, headId: tB.donHeadId, paymentMethodId: tB.cashId, amount: 5_000, idempotencyKey: key('gapFail') },
        { now: NOW },
      );
      expect(failed).toEqual({ ok: false, code: 'SERVER_ERROR' });
    } finally {
      await exec('DROP TRIGGER zz_fail_audit');
    }

    const seqMid = Number((await rows("SELECT last_no FROM receipt_sequences WHERE tenant_id = ? AND year = 2026", [tB.tenantId]))[0]!.last_no);
    expect(seqMid).toBe(seqBefore);

    const nextOk = await postEntry(
      tB.adminCtx,
      deps(),
      { type: 'income', fundId: tB.gfId, headId: tB.donHeadId, paymentMethodId: tB.cashId, amount: 5_000, idempotencyKey: key('gapOk') },
      { now: NOW },
    );
    expect(nextOk.ok).toBe(true);
    if (!nextOk.ok) return;
    expect(nextOk.data.receipt?.seq).toBe(seqBefore + 1);
  });
});

describe('authorisation, collector scope, master-data & cross-tenant guards', () => {
  it('enforces collector assigned heads, today-only rule, and no expense permission', async () => {
    const okColl = await postEntry(
      tB.collectorCtx,
      deps(),
      { type: 'income', fundId: tB.gfId, headId: tB.donHeadId, paymentMethodId: tB.cashId, amount: 10_000, idempotencyKey: key('collOk') },
      { now: NOW },
    );
    expect(okColl.ok).toBe(true);

    const wrongHead = await postEntry(
      tB.collectorCtx,
      deps(),
      { type: 'income', fundId: tB.gfId, headId: tB.officeHeadId, paymentMethodId: tB.cashId, amount: 10_000, idempotencyKey: key('collBadH') },
      { now: NOW },
    );
    expect(wrongHead).toEqual({ ok: false, code: 'FORBIDDEN' });

    const yesterday = await postEntry(
      tB.collectorCtx,
      deps(),
      { type: 'income', fundId: tB.gfId, headId: tB.donHeadId, paymentMethodId: tB.cashId, amount: 10_000, entryDate: '2026-11-23', idempotencyKey: key('collYest') },
      { now: NOW },
    );
    expect(yesterday).toEqual({ ok: false, code: 'FORBIDDEN' });

    const collExp = await postEntry(
      tB.collectorCtx,
      deps(),
      { type: 'expense', fundId: tB.gfId, headId: tB.foodHeadId, paymentMethodId: tB.cashId, amount: 5_000, idempotencyKey: key('collExp') },
      { now: NOW },
    );
    expect(collExp).toEqual({ ok: false, code: 'FORBIDDEN' });
  });

  it('rejects cross-tenant ids, cross-tenant attachment keys, inactive records, system heads, wrong head kind/fund scope/subtype, and period locks', async () => {
    // Cross-tenant fund / head / pm / donor / subtype -> NOT_FOUND
    for (const patch of [
      { fundId: tB.gfId },
      { headId: tB.donHeadId },
      { paymentMethodId: tB.cashId },
      { donorId: tB.donorId },
      { subtypeId: tB.zakatSubtypeId },
    ]) {
      const r = await postEntry(
        tA.adminCtx,
        deps(),
        { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('xten'), ...patch },
        { now: NOW },
      );
      expect(r).toEqual({ ok: false, code: 'NOT_FOUND' });
    }

    // Cross-tenant / traversal attachment r2Key -> INVALID_ATTACHMENT
    for (const badKey of [`${tB.tenantId}/2026/11/a.webp`, `${tA.tenantId}/../${tB.tenantId}/a.webp`, `${tA.tenantId}//a.webp`]) {
      const r = await postEntry(
        tA.adminCtx,
        deps(),
        {
          type: 'income',
          fundId: tA.gfId,
          headId: tA.donHeadId,
          paymentMethodId: tA.cashId,
          amount: 1_000,
          attachments: [{ r2Key: badKey, mime: 'image/webp', sizeBytes: 1024 }],
          idempotencyKey: key('badatt'),
        },
        { now: NOW },
      );
      expect(r).toEqual({ ok: false, code: 'INVALID_ATTACHMENT' });
    }

    // System head forbidden
    const sysH = await postEntry(
      tA.adminCtx,
      deps(),
      { type: 'income', fundId: tA.gfId, headId: tA.systemGainHeadId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('sysH') },
      { now: NOW },
    );
    expect(sysH).toEqual({ ok: false, code: 'SYSTEM_HEAD_FORBIDDEN' });

    // Wrong head kind
    const wrongKind = await postEntry(
      tA.adminCtx,
      deps(),
      { type: 'income', fundId: tA.gfId, headId: tA.foodHeadId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('kind') },
      { now: NOW },
    );
    expect(wrongKind).toEqual({ ok: false, code: 'HEAD_KIND_MISMATCH' });

    // Subtype belongs to another head
    const subMismatch = await postEntry(
      tA.adminCtx,
      deps(),
      { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, subtypeId: tA.admissionSubtypeId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('subM') },
      { now: NOW },
    );
    expect(subMismatch).toEqual({ ok: false, code: 'SUBTYPE_MISMATCH' });

    // Fund-scoped head
    const ts = Date.now();
    const scopedHeadId = 'h-scoped-a';
    await exec("INSERT INTO heads (id,tenant_id,kind,code,name,scope,is_system,is_active,created_at,updated_at) VALUES (?,?,?,?,?,'fund',0,1,?,?)", [
      scopedHeadId, tA.tenantId, 'income', 'SCOPED_INC', 'Scoped', ts, ts,
    ]);
    await exec('INSERT INTO head_funds (tenant_id, head_id, fund_id) VALUES (?,?,?)', [tA.tenantId, scopedHeadId, tA.gfId]);
    expect(
      await postEntry(
        tA.adminCtx,
        deps(),
        { type: 'income', fundId: tA.mfId, headId: scopedHeadId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('hNoF') },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'HEAD_NOT_IN_FUND' });
    expect(
      (await postEntry(
        tA.adminCtx,
        deps(),
        { type: 'income', fundId: tA.gfId, headId: scopedHeadId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('hOkF') },
        { now: NOW },
      )).ok,
    ).toBe(true);

    // Inactive fund / head / subtype / pm / donor
    await exec('UPDATE funds SET is_active = 0 WHERE id = ?', [tA.ffId]);
    expect(await postEntry(tA.adminCtx, deps(), { type: 'income', fundId: tA.ffId, headId: tA.donHeadId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('inF') }, { now: NOW })).toEqual({ ok: false, code: 'FUND_INACTIVE' });
    await exec('UPDATE funds SET is_active = 1 WHERE id = ?', [tA.ffId]);

    await exec('UPDATE heads SET is_active = 0 WHERE id = ?', [tA.officeHeadId]);
    expect(await postEntry(tA.adminCtx, deps(), { type: 'income', fundId: tA.gfId, headId: tA.officeHeadId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('inH') }, { now: NOW })).toEqual({ ok: false, code: 'HEAD_INACTIVE' });
    await exec('UPDATE heads SET is_active = 1 WHERE id = ?', [tA.officeHeadId]);

    await exec('UPDATE head_subtypes SET is_active = 0 WHERE id = ?', [tA.zakatSubtypeId]);
    expect(await postEntry(tA.adminCtx, deps(), { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, subtypeId: tA.zakatSubtypeId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('inS') }, { now: NOW })).toEqual({ ok: false, code: 'SUBTYPE_INACTIVE' });
    await exec('UPDATE head_subtypes SET is_active = 1 WHERE id = ?', [tA.zakatSubtypeId]);

    await exec('UPDATE payment_methods SET is_active = 0 WHERE id = ?', [tA.bkashId]);
    expect(await postEntry(tA.adminCtx, deps(), { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, paymentMethodId: tA.bkashId, amount: 1_000, idempotencyKey: key('inPM') }, { now: NOW })).toEqual({ ok: false, code: 'PAYMENT_METHOD_INACTIVE' });
    await exec('UPDATE payment_methods SET is_active = 1 WHERE id = ?', [tA.bkashId]);

    await exec('UPDATE donors SET is_active = 0 WHERE id = ?', [tA.donorId]);
    expect(await postEntry(tA.adminCtx, deps(), { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, donorId: tA.donorId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('inD') }, { now: NOW })).toEqual({ ok: false, code: 'DONOR_INACTIVE' });
    await exec('UPDATE donors SET is_active = 1 WHERE id = ?', [tA.donorId]);

    // Period lock
    await exec('INSERT INTO period_locks (tenant_id, period, locked_by, locked_at) VALUES (?,?,?,?)', [tA.tenantId, '2026-11', tA.adminUser.id, ts]);
    expect(await postEntry(tA.adminCtx, deps(), { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('lock') }, { now: NOW })).toEqual({ ok: false, code: 'PERIOD_LOCKED' });
    await exec('DELETE FROM period_locks WHERE tenant_id = ? AND period = ?', [tA.tenantId, '2026-11']);
  });

  it('handles suspended tenant, read-only impersonation, and write-mode impersonation (actor != createdBy)', async () => {
    const readOnlyCtx: Ctx = Object.freeze({ ...tA.adminCtx, writable: false });
    expect(
      await postEntry(readOnlyCtx, deps(), { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('ro') }, { now: NOW }),
    ).toEqual({ ok: false, code: 'READ_ONLY' });

    const suspCtx: Ctx = Object.freeze({
      ...tA.adminCtx,
      tenant: Object.freeze({ ...tA.adminCtx.tenant, status: 'suspended' as const }),
      writable: false,
    });
    expect(
      await postEntry(suspCtx, deps(), { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('susp') }, { now: NOW }),
    ).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });

    // Stale context caught inside write() by tenantMeta()
    await exec("UPDATE tenants SET status = 'suspended' WHERE id = ?", [tA.tenantId]);
    try {
      expect(
        await postEntry(tA.adminCtx, deps(), { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, paymentMethodId: tA.cashId, amount: 1_000, idempotencyKey: key('staleSusp') }, { now: NOW }),
      ).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });
    } finally {
      await exec("UPDATE tenants SET status = 'active' WHERE id = ?", [tA.tenantId]);
    }

    // Impersonation write mode: actor differs from effective user
    const saUser = await createUser('u-sa-imp', { superAdmin: 1 });
    const writeImpCtx: Ctx = Object.freeze({ ...tA.cashierCtx, actor: Object.freeze(saUser) });
    const impRes = await postEntry(
      writeImpCtx,
      deps(),
      { type: 'income', fundId: tA.gfId, headId: tA.donHeadId, paymentMethodId: tA.cashId, amount: 2_000, idempotencyKey: key('impW') },
      { now: NOW },
    );
    expect(impRes.ok).toBe(true);
    if (!impRes.ok) return;
    expect(impRes.data.entry.createdBy).toBe(tA.cashierUser.id);
    expect(impRes.data.entry.actorUserId).toBe(saUser.id);
    const [a] = await rows("SELECT actor_user_id, effective_user_id FROM audit_logs WHERE entity_id = ? AND action = 'entry.post'", [impRes.data.entry.id]);
    expect(a).toEqual({ actor_user_id: saUser.id, effective_user_id: tA.cashierUser.id });
  });
});

describe('beginWrite() and INSERT OR REPLACE protection through postEntry()', () => {
  it('opens exactly 1 write tx with recursive_triggers ON and blocks INSERT OR REPLACE over an existing audit row', async () => {
    const first = await postEntry(
      tB.adminCtx,
      deps(),
      { type: 'income', fundId: tB.gfId, headId: tB.donHeadId, paymentMethodId: tB.cashId, amount: 3_000, idempotencyKey: key('repTarget') },
      { now: NOW },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const [existingAudit] = await rows("SELECT id, action FROM audit_logs WHERE entity_id = ? AND action = 'entry.post'", [first.data.entry.id]);
    const seqBefore = Number((await rows("SELECT last_no FROM receipt_sequences WHERE tenant_id = ? AND year = 2026", [tB.tenantId]))[0]!.last_no);

    const executed: string[] = [];
    let txCount = 0;
    const spyClient = new Proxy(client, {
      get(target, prop) {
        if (prop === 'transaction') {
          return async (mode: never) => {
            txCount++;
            const tx = await target.transaction(mode);
            return new Proxy(tx, {
              get(t, p) {
                if (p === 'execute') {
                  return async (stmt: { sql?: string; args?: unknown[] } | string) => {
                    const sqlStr = typeof stmt === 'string' ? stmt : (stmt.sql ?? '');
                    executed.push(sqlStr);
                    return t.execute(stmt as never);
                  };
                }
                if (p === 'commit') {
                  return async () => {
                    // Attempt INSERT OR REPLACE inside the live postEntry() write transaction before commit
                    await t.execute({
                      sql: 'INSERT OR REPLACE INTO audit_logs (id, tenant_id, action, created_at) VALUES (?, ?, ?, ?)',
                      args: [String(existingAudit!.id), tB.tenantId, 'forged', Date.now()],
                    });
                    return t.commit();
                  };
                }
                const v = (t as never)[p as never] as unknown;
                return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
              },
            });
          };
        }
        const v = (target as never)[prop as never] as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    }) as Client;

    const badKey = key('repAttempt');
    const attacked = await postEntry(
      tB.adminCtx,
      deps(spyClient),
      { type: 'income', fundId: tB.gfId, headId: tB.donHeadId, paymentMethodId: tB.cashId, amount: 4_000, idempotencyKey: badKey },
      { now: NOW },
    );

    expect(txCount).toBe(1);
    expect(executed.some((s) => /PRAGMA recursive_triggers\s*=\s*ON/i.test(s))).toBe(true);
    expect(executed.some((s) => /PRAGMA foreign_keys\s*=\s*ON/i.test(s))).toBe(true);
    expect(attacked).toEqual({ ok: false, code: 'AUDIT_IMMUTABLE' });

    // Existing audit row is untouched, attacked entry & receipt rolled back, and sequence has no gap
    const [afterAudit] = await rows('SELECT action FROM audit_logs WHERE id = ?', [existingAudit!.id]);
    expect(afterAudit!.action).toBe('entry.post');
    expect(await rows('SELECT id FROM journal_entries WHERE tenant_id = ? AND idempotency_key = ?', [tB.tenantId, badKey])).toHaveLength(0);
    expect(Number((await rows("SELECT last_no FROM receipt_sequences WHERE tenant_id = ? AND year = 2026", [tB.tenantId]))[0]!.last_no)).toBe(seqBefore);
  });
});

/**
 * P10-S02 integration & unit tests:
 *  - Bangla QR static payload & DTO generation without reading/exposing configEncrypted secrets
 *  - Submit bank slip & bangla_qr pending payment intents (collector head scope, validation, R2 key)
 *  - Collector blocked from reconcile, reject, and slip URL (FORBIDDEN)
 *  - Single-reconcile enforcement & concurrent race (ALREADY_RECONCILED on 2nd attempt)
 *  - Duplicate providerTxnId blocked (same-tenant & cross-tenant PAYMENT_DUPLICATE_TXN)
 *  - Optional feePoisha posts separate GATEWAY_FEE expense leaving gross income intact
 *  - Entry date bounds & period lock checks during reconciliation
 *  - Reject pending intent -> cancelled + audit
 *  - Presigned slip GET URL + suspended tenant + cross-tenant isolation
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadDonorTransferData, submitDonorPaymentReport } from '@/db/repo';
import { reviewDonorPaymentReport } from './donor-reports';
import { migrateDb } from '@/db/migrate';
import { resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { buildQrSvgPath } from '@/lib/qr';
import {
  buildBanglaQrDisplayDto,
  buildBanglaQrDisplays,
  buildStaticBanglaQrPayload,
  listTenantBanglaQrDisplays,
} from './banglaqr';
import { encryptSecretJson } from './crypto';
import {
  getPaymentsWorkspace,
  getPendingPaymentSlipUrl,
  reconcilePaymentIntent,
  rejectPendingPaymentIntent,
  submitManualPaymentIntent,
} from './reconcile';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
const TEST_ENC_KEY = randomBytes(32).toString('base64');
const NOW = new Date('2026-11-28T06:00:00Z'); // 12:00 Asia/Dhaka (2026-11-28)
const R2_ENV = {
  R2_ACCOUNT_ID: 'acc-test-123',
  R2_ACCESS_KEY_ID: 'key-test-123',
  R2_SECRET_ACCESS_KEY: 'secret-test-123',
  R2_BUCKET: 'arqamiq-test',
};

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
  banglaQrId: string;
  bkashId: string;
  inactiveQrId: string;
  donHeadId: string;
  officeHeadId: string;
  gatewayFeeHeadId: string;
  zakatSubtypeId: string;
  donorId: string;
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

async function setupTenant(tag: string, prefix: string): Promise<TenantFixtures> {
  const ts = Date.now();
  const tenantId = `ten-${tag}`;
  const slug = `inst-${tag}`;
  const adminUser = await createUser(`u-${tag}-admin`);
  const cashierUser = await createUser(`u-${tag}-cashier`);
  const collectorUser = await createUser(`u-${tag}-collector`);

  await exec(
    'INSERT INTO tenants (id,slug,name,name_bn,mobile,address,receipt_prefix,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [tenantId, slug, `Madrasa ${tag}`, `মাদরাসা ${tag}`, '+8801700000000', 'Dhaka', prefix, 'active', adminUser.id, ts, ts],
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
  const subtypes = await rows('SELECT id, code FROM head_subtypes WHERE tenant_id = ?', [tenantId]);

  const byCode = (list: Record<string, unknown>[], code: string) => String(list.find((r) => r.code === code)!.id);
  const gfId = byCode(funds, 'GF');
  const mfId = byCode(funds, 'MF');
  const donHeadId = byCode(heads, 'DONATION');
  const officeHeadId = byCode(heads, 'OFFICE_INCOME');
  const gatewayFeeHeadId = byCode(heads, 'GATEWAY_FEE');
  const zakatSubtypeId = byCode(subtypes, 'ZAKAT');

  const bankId = `pm-${tag}-bank`;
  const banglaQrId = `pm-${tag}-bqr`;
  const bkashId = `pm-${tag}-bkash`;
  const inactiveQrId = `pm-${tag}-inactive-qr`;

  const encryptedSecret = encryptSecretJson(
    {
      appKey: `SUPER_SECRET_KEY_${tag}`,
      appSecret: `SUPER_SECRET_APP_${tag}`,
      password: `TOP_SECRET_PASSWORD_${tag}`,
      webhookSecret: `WEBHOOK_SECRET_${tag}`,
    },
    TEST_ENC_KEY,
  );

  await exec(
    'INSERT INTO payment_methods (id,tenant_id,type,label,account_number,config_encrypted,is_active,created_at) VALUES (?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?)',
    [
      bankId, tenantId, 'bank', 'Islami Bank A/C', '2050123456789', null, 1, ts,
      banglaQrId, tenantId, 'bangla_qr', 'Bangla QR Merchant', '01711223344', null, 1, ts + 1,
      bkashId, tenantId, 'bkash', 'bKash Merchant', '01811223344', encryptedSecret, 1, ts + 2,
      inactiveQrId, tenantId, 'bangla_qr', 'Old QR', '01900000000', null, 0, ts + 3,
    ],
  );

  await exec('INSERT INTO member_head_scopes (tenant_id, membership_id, head_id) VALUES (?,?,?)', [
    tenantId,
    mCollId,
    donHeadId,
  ]);

  const donorId = `don-${tag}-1`;
  await exec(
    'INSERT INTO donors (id,tenant_id,donor_code,name,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,1,?,?,?)',
    [donorId, tenantId, 'D-0001', `Donor ${tag}`, adminUser.id, ts, ts],
  );

  const adminCtx = (await resolveCtx(db, adminUser, slug))!;
  const cashierCtx = (await resolveCtx(db, cashierUser, slug))!;
  const collectorCtx = (await resolveCtx(db, collectorUser, slug))!;

  return {
    tenantId,
    slug,
    gfId,
    mfId,
    cashId: String(cash!.id),
    bankId,
    banglaQrId,
    bkashId,
    inactiveQrId,
    donHeadId,
    officeHeadId,
    gatewayFeeHeadId,
    zakatSubtypeId,
    donorId,
    adminCtx,
    cashierCtx,
    collectorCtx,
  };
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-reconcile-'));
  client = createClient({ url: `file:${path.join(dir, 'test.db')}` });
  db = drizzle(client, { schema });
  await migrateDb(client);
  tA = await setupTenant('a', 'RQA');
  tB = await setupTenant('b', 'RQB');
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

it('posts a donor-reported transfer only once after a cashier verifies and allocates it', async () => {
  await exec('UPDATE payment_methods SET donor_transfer_enabled = 1 WHERE tenant_id = ? AND id = ?', [tA.tenantId, tA.bkashId]);
  await exec('INSERT INTO donor_sessions (id, donor_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)', [
    'donor-payment-session', tA.donorId, 'donor-payment-session-hash', NOW.getTime() + 60_000, NOW.getTime(),
  ]);
  const input = {
    sessionId: 'donor-payment-session', donorId: tA.donorId, tenantId: tA.tenantId,
    paymentMethodId: tA.bkashId, reference: 'REPORT01', amount: 20_000, note: 'Transfer confirmation', now: NOW,
  };
  expect((await loadDonorTransferData(db, tA.tenantId, tA.donorId)).accounts.map((account) => account.id)).toEqual([tA.bkashId]);
  expect(await submitDonorPaymentReport(client, { ...input, paymentMethodId: tB.bkashId })).toBeNull();
  const report = await submitDonorPaymentReport(client, input);
  expect(report).toBeTruthy();
  expect(await submitDonorPaymentReport(client, input)).toBe(report);
  expect(await submitDonorPaymentReport(client, { ...input, amount: 30_000 })).toBeNull();
  expect((await loadDonorTransferData(db, tA.tenantId, tB.donorId)).reports).toEqual([]);
  const review = { id: report, decision: 'accept', verified: true, fundId: tA.gfId, headId: tA.donHeadId, entryDate: '2026-11-28' };
  expect(await rows('SELECT id FROM journal_entries WHERE tenant_id = ? AND idempotency_key = ?', [tA.tenantId, 'pi:' + report])).toEqual([]);
  expect(await reviewDonorPaymentReport(tA.collectorCtx, { db, client }, review, NOW)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(await reviewDonorPaymentReport(tB.cashierCtx, { db, client }, review, NOW)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  expect(await reviewDonorPaymentReport(tA.cashierCtx, { db, client }, { ...review, verified: false }, NOW)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  const results = await Promise.all([
    reviewDonorPaymentReport(tA.cashierCtx, { db, client }, review, NOW),
    reviewDonorPaymentReport(tA.cashierCtx, { db, client }, review, NOW),
  ]);
  expect(results).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true })]);
  expect(await rows('SELECT id FROM journal_entries WHERE tenant_id = ? AND idempotency_key = ?', [tA.tenantId, 'pi:' + report])).toHaveLength(1);
  const rejected = await submitDonorPaymentReport(client, { ...input, reference: 'REPORT02' });
  expect(await reviewDonorPaymentReport(tA.cashierCtx, { db, client }, { id: rejected, decision: 'reject' }, NOW))
    .toEqual({ ok: true, data: { status: 'rejected', entryId: null } });
  expect(await reviewDonorPaymentReport(tA.cashierCtx, { db, client }, { ...review, id: rejected }, NOW))
    .toMatchObject({ ok: false, code: 'ALREADY_RECONCILED' });
  expect(await rows('SELECT id FROM journal_entries WHERE tenant_id = ? AND idempotency_key = ?', [tA.tenantId, 'pi:' + rejected])).toEqual([]);
});

describe('Bangla QR static payload & DTO generation', () => {
  it('builds deterministic static EMVCo Bangla QR payloads and SVG paths without leaking configEncrypted secrets', async () => {
    const payload = buildStaticBanglaQrPayload({
      paymentMethodId: 'pm-1',
      type: 'bangla_qr',
      label: 'Madrasa QR',
      accountNumber: '01711223344',
      merchantName: 'Al-Noor Madrasa',
    });

    expect(payload.startsWith('000201010211')).toBe(true);
    expect(payload).toMatch(/6304[0-9A-F]{4}$/);
    expect(payload).toContain('01711223344');
    expect(payload).toContain('bd.banglaqr.bangla_qr');

    const svg = buildQrSvgPath(payload);
    expect(svg.size).toBeGreaterThan(20);
    expect(svg.path.length).toBeGreaterThan(100);

    const displays = await listTenantBanglaQrDisplays(tA.collectorCtx, { db, client }, 'en');
    expect(displays).toHaveLength(2); // bangla_qr + bkash; excludes cash, bank, and inactiveQrId
    expect(displays[0]!.paymentMethodId).toBe(tA.banglaQrId);
    expect(displays[0]!.type).toBe('bangla_qr');
    expect(displays[1]!.paymentMethodId).toBe(tA.bkashId);
    expect(displays[1]!.type).toBe('bkash');

    const serialized = JSON.stringify(displays);
    expect(serialized).not.toContain('configEncrypted');
    expect(serialized).not.toContain('SUPER_SECRET');
    expect(serialized).not.toContain('TOP_SECRET');
    expect(serialized).not.toContain('WEBHOOK_SECRET');
  });

  it('skips inactive, cash, and bank rows in buildBanglaQrDisplayDto / buildBanglaQrDisplays', () => {
    expect(
      buildBanglaQrDisplayDto(
        { id: '1', type: 'cash', label: 'Cash', accountNumber: null, isActive: true },
        'Inst',
      ),
    ).toBeNull();
    expect(
      buildBanglaQrDisplayDto(
        { id: '2', type: 'bank', label: 'Bank', accountNumber: '123', isActive: true },
        'Inst',
      ),
    ).toBeNull();
    expect(
      buildBanglaQrDisplayDto(
        { id: '3', type: 'bangla_qr', label: 'QR', accountNumber: '017', isActive: false },
        'Inst',
      ),
    ).toBeNull();

    const sorted = buildBanglaQrDisplays(
      [
        { id: 'n1', type: 'nagad', label: 'Nagad', accountNumber: '019', isActive: true },
        { id: 'b1', type: 'bangla_qr', label: 'Main QR', accountNumber: '017', isActive: true },
      ],
      'Inst',
    );
    expect(sorted.map((s) => s.paymentMethodId)).toEqual(['b1', 'n1']);
  });
});

describe('Manual payment intent submission & reconciliation', () => {
  it('allows collector to submit bank slip and cashier to submit bangla_qr pending intent', async () => {
    const slipKey = `${tA.tenantId}/2026/11/01JB123456789ABCDEFGHJKMNP.webp`;
    const bankRes = await submitManualPaymentIntent(
      tA.collectorCtx,
      { db, client },
      {
        provider: 'bank',
        paymentMethodId: tA.bankId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        subtypeId: tA.zakatSubtypeId,
        donorId: tA.donorId,
        payerMobile: '01712345678',
        payerName: 'Abdul Karim',
        bankName: 'Islami Bank Motijheel',
        reference: 'SLIP-8801',
        note: 'Monthly donation slip',
        amount: 250_000, // ৳2,500
        slip: { r2Key: slipKey, mime: 'image/webp', sizeBytes: 42_000, width: 1200, height: 900 },
      },
      { now: NOW },
    );

    expect(bankRes.ok).toBe(true);
    if (!bankRes.ok) return;
    expect(bankRes.data.intent.status).toBe('pending');
    expect(bankRes.data.intent.entryId).toBeNull();
    expect(bankRes.data.intent.reconciledBy).toBeNull();
    expect(bankRes.data.intent.payerMobile).toBe('+8801712345678');

    const [submitAudit] = await rows(
      "SELECT action, entity_id FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'payment_intent.submit'",
      [tA.tenantId, bankRes.data.intent.id],
    );
    expect(submitAudit?.entity_id).toBe(bankRes.data.intent.id);

    const qrRes = await submitManualPaymentIntent(
      tA.cashierCtx,
      { db, client },
      {
        provider: 'bangla_qr',
        paymentMethodId: tA.banglaQrId,
        fundId: tA.gfId,
        headId: tA.officeHeadId,
        amount: 100_000,
        reference: 'QR-REF-99',
      },
      { now: NOW },
    );
    expect(qrRes.ok).toBe(true);
    if (!qrRes.ok) return;
    expect(qrRes.data.intent.status).toBe('pending');
    expect(qrRes.data.intent.provider).toBe('bangla_qr');
  });

  it('rejects collector outside head scope, provider/method mismatch, and invalid/cross-tenant slip key', async () => {
    // Unassigned head (OFFICE_INCOME) for collector
    const unassigned = await submitManualPaymentIntent(
      tA.collectorCtx,
      { db, client },
      {
        provider: 'bank',
        paymentMethodId: tA.bankId,
        fundId: tA.gfId,
        headId: tA.officeHeadId,
        amount: 50_000,
      },
      { now: NOW },
    );
    expect(unassigned).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Provider mismatch (bank provider with bangla_qr paymentMethod)
    const mismatch = await submitManualPaymentIntent(
      tA.cashierCtx,
      { db, client },
      {
        provider: 'bank',
        paymentMethodId: tA.banglaQrId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        amount: 50_000,
      },
      { now: NOW },
    );
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.code).toBe('INVALID_INPUT');

    // Cross-tenant R2 key
    const badSlip = await submitManualPaymentIntent(
      tA.collectorCtx,
      { db, client },
      {
        provider: 'bank',
        paymentMethodId: tA.bankId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        amount: 50_000,
        slip: {
          r2Key: `${tB.tenantId}/2026/11/01JB123456789ABCDEFGHJKMNP.webp`,
          mime: 'image/webp',
          sizeBytes: 12_000,
        },
      },
      { now: NOW },
    );
    expect(badSlip).toEqual({ ok: false, code: 'INVALID_ATTACHMENT' });
  });

  it('blocks collector from reconciling, rejecting, or reading pending slip URLs (FORBIDDEN)', async () => {
    const sub = await submitManualPaymentIntent(
      tA.collectorCtx,
      { db, client },
      {
        provider: 'bank',
        paymentMethodId: tA.bankId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        amount: 80_000,
        slip: {
          r2Key: `${tA.tenantId}/2026/11/01JB123456789ABCDEFGHJKL01.webp`,
          mime: 'image/webp',
          sizeBytes: 25_000,
        },
      },
      { now: NOW },
    );
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;

    const rec = await reconcilePaymentIntent(
      tA.collectorCtx,
      { db, client },
      { intentId: sub.data.intent.id, providerTxnId: 'COLL-TRY-1' },
      { now: NOW },
    );
    expect(rec).toEqual({ ok: false, code: 'FORBIDDEN' });

    const rej = await rejectPendingPaymentIntent(
      tA.collectorCtx,
      { db, client },
      { intentId: sub.data.intent.id, reason: 'Collector trying to reject' },
      { now: NOW },
    );
    expect(rej).toEqual({ ok: false, code: 'FORBIDDEN' });

    const slipRes = await getPendingPaymentSlipUrl(tA.collectorCtx, { db, client }, R2_ENV, sub.data.intent.id, NOW);
    expect(slipRes).toEqual({ ok: false, code: 'FORBIDDEN' });
  });

  it('enforces single-reconcile (ALREADY_RECONCILED) even under concurrent race and links slip attachment + receipt', async () => {
    const slipKey = `${tA.tenantId}/2026/11/01JB123456789ABCDEFGHJKL02.webp`;
    const sub = await submitManualPaymentIntent(
      tA.collectorCtx,
      { db, client },
      {
        provider: 'bank',
        paymentMethodId: tA.bankId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        donorId: tA.donorId,
        amount: 150_000,
        reference: 'BANK-REF-RACE',
        slip: { r2Key: slipKey, mime: 'image/webp', sizeBytes: 31_000, width: 1000, height: 800 },
      },
      { now: NOW },
    );
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;
    const intentId = sub.data.intent.id;

    // Cashier can view presigned slip GET URL
    const slipUrl = await getPendingPaymentSlipUrl(tA.cashierCtx, { db, client }, R2_ENV, intentId, NOW);
    expect(slipUrl.ok).toBe(true);
    if (slipUrl.ok) {
      expect(slipUrl.data.url).toContain(encodeURIComponent(tA.tenantId));
      expect(slipUrl.data.url).toContain('X-Amz-Signature=');
    }

    // Concurrent race: two reconcile calls at once
    const [r1, r2] = await Promise.all([
      reconcilePaymentIntent(
        tA.cashierCtx,
        { db, client },
        { intentId, providerTxnId: 'FT-RACE-001' },
        { now: NOW },
      ),
      reconcilePaymentIntent(
        tA.adminCtx,
        { db, client },
        { intentId, providerTxnId: 'FT-RACE-002' },
        { now: NOW },
      ),
    ]);

    const okResults = [r1, r2].filter((r) => r.ok);
    const errResults = [r1, r2].filter((r) => !r.ok);
    expect(okResults).toHaveLength(1);
    expect(errResults).toHaveLength(1);
    expect(errResults[0]).toEqual({ ok: false, code: 'ALREADY_RECONCILED' });

    const winner = okResults[0]!;
    if (!winner.ok) return;
    expect(winner.data.intent.status).toBe('reconciled');
    expect(winner.data.intent.entryId).toBe(winner.data.entry.id);
    expect(winner.data.receipt).not.toBeNull();
    expect(winner.data.entry.amount).toBe(150_000);

    // Slip was attached to the posted journal entry
    const atts = await rows(
      "SELECT r2_key FROM attachments WHERE tenant_id = ? AND entity_type = 'journal_entry' AND entity_id = ?",
      [tA.tenantId, winner.data.entry.id],
    );
    expect(atts).toHaveLength(1);
    expect(atts[0]?.r2_key).toBe(slipKey);

    // Exactly 1 journal entry for pi:<intentId>
    const jes = await rows('SELECT id FROM journal_entries WHERE tenant_id = ? AND idempotency_key = ?', [
      tA.tenantId,
      `pi:${intentId}`,
    ]);
    expect(jes).toHaveLength(1);

    // Third sequential attempt also returns ALREADY_RECONCILED
    const r3 = await reconcilePaymentIntent(
      tA.cashierCtx,
      { db, client },
      { intentId, providerTxnId: 'FT-RACE-003' },
      { now: NOW },
    );
    expect(r3).toEqual({ ok: false, code: 'ALREADY_RECONCILED' });
  });

  it('blocks duplicate providerTxnId on same tenant and cross-tenant (PAYMENT_DUPLICATE_TXN) with full rollback', async () => {
    const s1 = await submitManualPaymentIntent(
      tA.cashierCtx,
      { db, client },
      { provider: 'bank', paymentMethodId: tA.bankId, fundId: tA.gfId, headId: tA.donHeadId, amount: 40_000 },
      { now: NOW },
    );
    const s2 = await submitManualPaymentIntent(
      tA.cashierCtx,
      { db, client },
      { provider: 'bank', paymentMethodId: tA.bankId, fundId: tA.gfId, headId: tA.donHeadId, amount: 45_000 },
      { now: NOW },
    );
    const sB = await submitManualPaymentIntent(
      tB.cashierCtx,
      { db, client },
      { provider: 'bank', paymentMethodId: tB.bankId, fundId: tB.gfId, headId: tB.donHeadId, amount: 55_000 },
      { now: NOW },
    );
    expect(s1.ok && s2.ok && sB.ok).toBe(true);
    if (!s1.ok || !s2.ok || !sB.ok) return;

    const okRec = await reconcilePaymentIntent(
      tA.cashierCtx,
      { db, client },
      { intentId: s1.data.intent.id, providerTxnId: 'DUP-BANK-TXN-77' },
      { now: NOW },
    );
    expect(okRec.ok).toBe(true);

    // Same-tenant duplicate (even with surrounding whitespace)
    const sameDup = await reconcilePaymentIntent(
      tA.cashierCtx,
      { db, client },
      { intentId: s2.data.intent.id, providerTxnId: '  DUP-BANK-TXN-77  ' },
      { now: NOW },
    );
    expect(sameDup).toEqual({ ok: false, code: 'PAYMENT_DUPLICATE_TXN' });

    // Cross-tenant duplicate hits unique(provider, provider_txn_id) and rolls back journal entry cleanly
    const crossDup = await reconcilePaymentIntent(
      tB.cashierCtx,
      { db, client },
      { intentId: sB.data.intent.id, providerTxnId: 'DUP-BANK-TXN-77' },
      { now: NOW },
    );
    expect(crossDup).toEqual({ ok: false, code: 'PAYMENT_DUPLICATE_TXN' });

    // Confirm Tenant B's journal entry rolled back and intent remains pending
    const jesB = await rows('SELECT id FROM journal_entries WHERE tenant_id = ? AND idempotency_key = ?', [
      tB.tenantId,
      `pi:${sB.data.intent.id}`,
    ]);
    expect(jesB).toHaveLength(0);
    const [piB] = await rows('SELECT status, entry_id FROM payment_intents WHERE id = ?', [sB.data.intent.id]);
    expect(piB?.status).toBe('pending');
    expect(piB?.entry_id).toBeNull();
  });

  it('posts optional feePoisha as a separate GATEWAY_FEE expense while keeping income gross', async () => {
    const sub = await submitManualPaymentIntent(
      tA.cashierCtx,
      { db, client },
      {
        provider: 'bangla_qr',
        paymentMethodId: tA.banglaQrId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        amount: 200_000, // ৳2,000 gross
        reference: 'QR-FEE-TEST',
      },
      { now: NOW },
    );
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;

    const rec = await reconcilePaymentIntent(
      tA.cashierCtx,
      { db, client },
      {
        intentId: sub.data.intent.id,
        providerTxnId: 'BQR-TRX-2026-01',
        feePoisha: 3_000, // ৳30 fee
      },
      { now: NOW },
    );
    expect(rec.ok).toBe(true);
    if (!rec.ok) return;

    expect(rec.data.entry.type).toBe('income');
    expect(rec.data.entry.amount).toBe(200_000);
    expect(rec.data.feeEntry).not.toBeNull();
    expect(rec.data.feeEntry?.type).toBe('expense');
    expect(rec.data.feeEntry?.headId).toBe(tA.gatewayFeeHeadId);
    expect(rec.data.feeEntry?.amount).toBe(3_000);
    expect(rec.data.feeEntry?.idempotencyKey).toBe(`pi-fee:${sub.data.intent.id}`);

    // Liquid account for Bangla QR holds net 197,000 (200,000 Cr income - 3,000 Dr fee)
    const [liqAcc] = await rows(
      "SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND fund_id = ? AND type = 'asset_mobile' AND payment_method_id = ?",
      [tA.tenantId, tA.gfId, tA.banglaQrId],
    );
    expect(Number(liqAcc?.balance)).toBe(197_000);

    // Tenant trial balance stays strictly 0
    const [tb] = await rows('SELECT COALESCE(SUM(balance), 0) AS net FROM ledger_accounts WHERE tenant_id = ?', [
      tA.tenantId,
    ]);
    expect(Number(tb?.net)).toBe(0);
  });

  it('rejects pending intent to cancelled with reason and audit, and blocks later reconcile', async () => {
    const sub = await submitManualPaymentIntent(
      tA.collectorCtx,
      { db, client },
      {
        provider: 'bank',
        paymentMethodId: tA.bankId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        amount: 60_000,
      },
      { now: NOW },
    );
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;

    const rej = await rejectPendingPaymentIntent(
      tA.cashierCtx,
      { db, client },
      { intentId: sub.data.intent.id, reason: 'Slip image blurry and missing from statement' },
      { now: NOW },
    );
    expect(rej.ok).toBe(true);
    if (!rej.ok) return;
    expect(rej.data.intent.status).toBe('cancelled');
    expect(rej.data.intent.reconciledBy).toBe(tA.cashierCtx.user.id);

    const [auditRow] = await rows(
      "SELECT action FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'payment_intent.reject'",
      [tA.tenantId, sub.data.intent.id],
    );
    expect(auditRow?.action).toBe('payment_intent.reject');

    // Trying to reconcile a cancelled intent fails
    const recAfterCancel = await reconcilePaymentIntent(
      tA.cashierCtx,
      { db, client },
      { intentId: sub.data.intent.id, providerTxnId: 'AFTER-CANCEL-1' },
      { now: NOW },
    );
    expect(recAfterCancel).toEqual({ ok: false, code: 'PAYMENT_NOT_COMPLETED' });
  });

  it('enforces entryDate bounds, period locks, suspended tenant, and cross-tenant isolation', async () => {
    const sub = await submitManualPaymentIntent(
      tA.cashierCtx,
      { db, client },
      { provider: 'bank', paymentMethodId: tA.bankId, fundId: tA.gfId, headId: tA.donHeadId, amount: 30_000 },
      { now: NOW },
    );
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;

    // Future date
    const future = await reconcilePaymentIntent(
      tA.cashierCtx,
      { db, client },
      { intentId: sub.data.intent.id, providerTxnId: 'DT-1', entryDate: '2026-11-29' },
      { now: NOW },
    );
    expect(future).toEqual({ ok: false, code: 'FUTURE_DATE' });

    // Backdate exceeded (>7 days)
    const old = await reconcilePaymentIntent(
      tA.cashierCtx,
      { db, client },
      { intentId: sub.data.intent.id, providerTxnId: 'DT-2', entryDate: '2026-11-10' },
      { now: NOW },
    );
    expect(old).toEqual({ ok: false, code: 'BACKDATE_EXCEEDED' });

    // Period lock on 2026-11
    await exec('INSERT INTO period_locks (tenant_id, period, locked_by, locked_at) VALUES (?,?,?,?)', [
      tA.tenantId,
      '2026-11',
      tA.adminCtx.user.id,
      Date.now(),
    ]);
    const locked = await reconcilePaymentIntent(
      tA.cashierCtx,
      { db, client },
      { intentId: sub.data.intent.id, providerTxnId: 'DT-3', entryDate: '2026-11-27' },
      { now: NOW },
    );
    expect(locked).toEqual({ ok: false, code: 'PERIOD_LOCKED' });
    await exec('DELETE FROM period_locks WHERE tenant_id = ? AND period = ?', [tA.tenantId, '2026-11']);

    // Cross-tenant isolation: Tenant B cannot reconcile, reject, or get slip for Tenant A's intent
    expect(
      await reconcilePaymentIntent(
        tB.cashierCtx,
        { db, client },
        { intentId: sub.data.intent.id, providerTxnId: 'CROSS-TEN-1' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(
      await rejectPendingPaymentIntent(
        tB.cashierCtx,
        { db, client },
        { intentId: sub.data.intent.id, reason: 'Cross-tenant reject' },
        { now: NOW },
      ),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(
      await getPendingPaymentSlipUrl(tB.cashierCtx, { db, client }, R2_ENV, sub.data.intent.id, NOW),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Workspace isolation: collector in A only sees own submissions, cashier in B sees zero of A's intents
    const wsCollector = await getPaymentsWorkspace(tA.collectorCtx, { db, client }, 'en', NOW);
    expect(wsCollector.canReconcile).toBe(false);
    expect(wsCollector.pendingIntents.every((i) => i.submittedBy === tA.collectorCtx.user.id)).toBe(true);

    const wsB = await getPaymentsWorkspace(tB.cashierCtx, { db, client }, 'en', NOW);
    expect(wsB.pendingIntents.some((i) => i.id === sub.data.intent.id)).toBe(false);

    // Suspended tenant blocks submit, reconcile, reject
    await exec("UPDATE tenants SET status = 'suspended' WHERE id = ?", [tA.tenantId]);
    try {
      const suspendedAdminCtx = (await resolveCtx(db, tA.adminCtx.user, tA.slug))!;
      const sSub = await submitManualPaymentIntent(
        suspendedAdminCtx,
        { db, client },
        { provider: 'bank', paymentMethodId: tA.bankId, fundId: tA.gfId, headId: tA.donHeadId, amount: 10_000 },
        { now: NOW },
      );
      expect(sSub).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });

      const sRec = await reconcilePaymentIntent(
        suspendedAdminCtx,
        { db, client },
        { intentId: sub.data.intent.id, providerTxnId: 'SUSP-1' },
        { now: NOW },
      );
      expect(sRec).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });
    } finally {
      await exec("UPDATE tenants SET status = 'active' WHERE id = ?", [tA.tenantId]);
    }
  });
});

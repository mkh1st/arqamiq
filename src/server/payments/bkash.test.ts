/**
 * P10-S01 integration & unit tests:
 *  - AES-256-GCM provider config encryption/decryption, tamper & bad key rejection
 *  - HMAC-SHA256 webhook signature verification (constant-time)
 *  - Full bKash checkout lifecycle: created -> pending -> execute -> query -> paid (1 entry + receipt)
 *  - Redirect-only simulation never posting without server-side execute + query
 *  - Replayed & out-of-order webhooks as strict no-ops (1 journal entry only)
 *  - UNIQUE(provider, provider_txn_id) duplicate trxID rejection (same-tenant & cross-tenant)
 *  - Webhook route / handler HTTP 200 / 401 / 400 with zero leakage + proxy bypass
 *  - Settlement GATEWAY_FEE expense (pi-fee:<intentId>) with gross income preserved
 *  - Cross-tenant isolation, collector scope, and suspended-tenant protection
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { POST as bkashWebhookPost } from '@/app/api/webhooks/bkash/route';
import {
  confirmBkashPayment,
  createBkashCheckoutIntent,
  createBkashHttpAdapter,
  handleBkashWebhook,
  poishaToTakaString,
  signBkashWebhookPayload,
  verifyBkashWebhookSignature,
  type BkashGatewayAdapter,
} from './bkash';
import {
  createDonorBkashCheckout,
  getDonorBkashPortalData,
  isSafeBkashRedirectUrl,
} from './donor-bkash';
import {
  decryptSecretJson,
  decryptText,
  encryptSecretJson,
  encryptText,
  PaymentCryptoError,
} from './crypto';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
const TEST_ENC_KEY = randomBytes(32).toString('base64');
const TEST_WEBHOOK_SECRET = 'whsec_test_bkash_secret_987654321';
const NOW = new Date('2026-11-28T06:00:00Z'); // 12:00 Asia/Dhaka

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) =>
  (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

interface TenantFixtures {
  tenantId: string;
  slug: string;
  gfId: string;
  mfId: string;
  cashId: string;
  bkashId: string;
  donHeadId: string;
  officeHeadId: string;
  foodHeadId: string;
  gatewayFeeHeadId: string;
  zakatSubtypeId: string;
  donorId: string;
  pledgeId: string;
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
  const subtypes = await rows('SELECT id, code FROM head_subtypes WHERE tenant_id = ?', [tenantId]);

  const byCode = (list: Record<string, unknown>[], code: string) => String(list.find((r) => r.code === code)!.id);
  const gfId = byCode(funds, 'GF');
  const mfId = byCode(funds, 'MF');
  const donHeadId = byCode(heads, 'DONATION');
  const officeHeadId = byCode(heads, 'OFFICE_INCOME');
  const foodHeadId = byCode(heads, 'FOOD');
  const gatewayFeeHeadId = byCode(heads, 'GATEWAY_FEE');
  const zakatSubtypeId = byCode(subtypes, 'ZAKAT');

  const bkashId = `pm-${tag}-bkash`;
  const encryptedConfig = encryptSecretJson(
    {
      appKey: `app-key-${tag}`,
      appSecret: `app-secret-${tag}`,
      username: `user-${tag}`,
      password: `pass-${tag}`,
      webhookSecret: TEST_WEBHOOK_SECRET,
      sandbox: true,
    },
    TEST_ENC_KEY,
  );
  await exec(
    'INSERT INTO payment_methods (id,tenant_id,type,label,account_number,config_encrypted,is_active,created_at) VALUES (?,?,?,?,?,?,1,?)',
    [bkashId, tenantId, 'bkash', 'bKash Merchant', '01711000000', encryptedConfig, ts],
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

  const pledgeId = `pl-${tag}-1`;
  await exec(
    'INSERT INTO pledges (id,tenant_id,donor_id,fund_id,head_id,frequency,amount,start_period,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    [pledgeId, tenantId, donorId, gfId, donHeadId, 'monthly', 50_000, '2026-01', 'active', adminUser.id, ts, ts],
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
    bkashId,
    donHeadId,
    officeHeadId,
    foodHeadId,
    gatewayFeeHeadId,
    zakatSubtypeId,
    donorId,
    pledgeId,
    adminCtx,
    cashierCtx,
    collectorCtx,
  };
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-bkash-'));
  client = createClient({ url: `file:${path.join(dir, 'test.db')}` });
  db = drizzle(client, { schema });
  await migrateDb(client);
  tA = await setupTenant('a', 'AQA');
  tB = await setupTenant('b', 'AQB');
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

describe('AES-256-GCM provider config crypto', () => {
  it('round-trips plaintext & JSON with v1:<iv>:<tag>:<cipher> format and random IVs', () => {
    const config = { appKey: 'k1', appSecret: 's1', webhookSecret: 'w1' };
    const e1 = encryptSecretJson(config, TEST_ENC_KEY);
    const e2 = encryptSecretJson(config, TEST_ENC_KEY);

    expect(e1).not.toBe(e2);
    const parts = e1.split(':');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('v1');
    expect(Buffer.from(parts[1]!, 'base64')).toHaveLength(12);
    expect(Buffer.from(parts[2]!, 'base64')).toHaveLength(16);

    expect(decryptSecretJson(e1, TEST_ENC_KEY)).toEqual(config);
    expect(decryptSecretJson(e2, TEST_ENC_KEY)).toEqual(config);
    expect(decryptText(encryptText('', TEST_ENC_KEY), TEST_ENC_KEY)).toBe('');
  });

  it('reads process.env.ENCRYPTION_KEY when no explicit key is supplied', () => {
    const prev = process.env.ENCRYPTION_KEY;
    try {
      process.env.ENCRYPTION_KEY = TEST_ENC_KEY;
      const enc = encryptText('merchant-secret');
      expect(decryptText(enc)).toBe('merchant-secret');
    } finally {
      if (prev === undefined) delete process.env.ENCRYPTION_KEY;
      else process.env.ENCRYPTION_KEY = prev;
    }
  });

  it('rejects tampered IV, auth tag, ciphertext, wrong key, missing key, and bad key length', () => {
    const enc = encryptText('top-secret', TEST_ENC_KEY);
    const [ver, ivB64, tagB64, cipherB64] = enc.split(':') as [string, string, string, string];

    const flipFirstByte = (b64: string) => {
      const buf = Buffer.from(b64, 'base64');
      buf[0] = buf[0]! ^ 0xff;
      return buf.toString('base64');
    };

    expect(() => decryptText(`${ver}:${flipFirstByte(ivB64)}:${tagB64}:${cipherB64}`, TEST_ENC_KEY)).toThrowError(
      PaymentCryptoError,
    );
    expect(() => decryptText(`${ver}:${ivB64}:${flipFirstByte(tagB64)}:${cipherB64}`, TEST_ENC_KEY)).toThrowError(
      PaymentCryptoError,
    );
    expect(() => decryptText(`${ver}:${ivB64}:${tagB64}:${flipFirstByte(cipherB64)}`, TEST_ENC_KEY)).toThrowError(
      PaymentCryptoError,
    );

    const wrongKey = randomBytes(32).toString('base64');
    expect(() => decryptText(enc, wrongKey)).toThrowError(
      expect.objectContaining({ name: 'PaymentCryptoError', code: 'DECRYPT_FAILED' }),
    );

    const prev = process.env.ENCRYPTION_KEY;
    delete process.env.ENCRYPTION_KEY;
    try {
      expect(() => encryptText('abc')).toThrowError(
        expect.objectContaining({ name: 'PaymentCryptoError', code: 'MISSING_KEY' }),
      );
    } finally {
      if (prev !== undefined) process.env.ENCRYPTION_KEY = prev;
    }

    expect(() => encryptText('abc', randomBytes(16).toString('base64'))).toThrowError(
      expect.objectContaining({ name: 'PaymentCryptoError', code: 'INVALID_KEY' }),
    );
    expect(() => encryptText('abc', 'not-valid-base64!!!')).toThrowError(
      expect.objectContaining({ name: 'PaymentCryptoError', code: 'INVALID_KEY' }),
    );
  });
});

describe('HMAC webhook signature & proxy bypass', () => {
  it('verifies valid hex, sha256=hex, and base64 signatures in constant time and rejects invalid ones', () => {
    const body = JSON.stringify({ paymentID: 'PAY-1', transactionStatus: 'Completed' });
    const hexSig = signBkashWebhookPayload(body, TEST_WEBHOOK_SECRET);
    const b64Sig = Buffer.from(hexSig, 'hex').toString('base64');

    expect(verifyBkashWebhookSignature({ rawBody: body, signatureHeader: hexSig, secret: TEST_WEBHOOK_SECRET })).toBe(
      true,
    );
    expect(
      verifyBkashWebhookSignature({
        rawBody: body,
        signatureHeader: `sha256=${hexSig}`,
        secret: TEST_WEBHOOK_SECRET,
      }),
    ).toBe(true);
    expect(verifyBkashWebhookSignature({ rawBody: body, signatureHeader: b64Sig, secret: TEST_WEBHOOK_SECRET })).toBe(
      true,
    );

    expect(
      verifyBkashWebhookSignature({ rawBody: `${body} `, signatureHeader: hexSig, secret: TEST_WEBHOOK_SECRET }),
    ).toBe(false);
    expect(verifyBkashWebhookSignature({ rawBody: body, signatureHeader: 'bad', secret: TEST_WEBHOOK_SECRET })).toBe(
      false,
    );
    expect(verifyBkashWebhookSignature({ rawBody: body, signatureHeader: hexSig, secret: 'wrong-secret' })).toBe(false);
    expect(verifyBkashWebhookSignature({ rawBody: body, signatureHeader: null, secret: TEST_WEBHOOK_SECRET })).toBe(
      false,
    );
  });

  it('excludes /api/webhooks/bkash from locale routing in src/proxy.ts and fails closed on db init error in route', async () => {
    const proxySrc = readFileSync(path.join(process.cwd(), 'src/proxy.ts'), 'utf8');
    expect(proxySrc).toContain("'/((?!api|trpc|_next|_vercel|icons|.*\\\\..*).*)'");
    expect(proxySrc).toContain("pathname.startsWith('/api/webhooks/')");
    expect(proxySrc).toContain('CSP_FORM_ACTION_ORIGINS');

    // Verify route.ts fails closed (503, zero error leakage) when auth/DB env is unconfigured.
    const prevAuth = process.env.BETTER_AUTH_SECRET;
    delete process.env.BETTER_AUTH_SECRET;
    try {
      const res = await bkashWebhookPost(
        new Request('https://arqamiq.app/api/webhooks/bkash', {
          method: 'POST',
          headers: { 'x-bkash-signature': 'a'.repeat(64) },
          body: JSON.stringify({ paymentID: 'PAY-1' }),
        }),
      );
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ ok: false, code: 'SERVER_ERROR' });
    } finally {
      if (prevAuth !== undefined) process.env.BETTER_AUTH_SECRET = prevAuth;
    }
  });

  it('formats poisha to exact Taka decimal strings and drives sandbox HTTP adapter', async () => {
    expect(poishaToTakaString(125_050)).toBe('1250.50');
    expect(poishaToTakaString(105)).toBe('1.05');

    const calls: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      calls.push(u);
      if (u.endsWith('/token/grant')) {
        return Response.json({ id_token: 'tok-123' });
      }
      if (u.endsWith('/checkout/create')) {
        return Response.json({ paymentID: 'PAY-HTTP-1', bkashURL: 'https://sandbox.bka.sh/pay/1' });
      }
      if (u.endsWith('/checkout/execute')) {
        return Response.json({ paymentID: 'PAY-HTTP-1', trxID: 'TRX-HTTP-1', transactionStatus: 'Completed', amount: '500.00' });
      }
      return Response.json({ paymentID: 'PAY-HTTP-1', trxID: 'TRX-HTTP-1', transactionStatus: 'Completed', amount: '500.00' });
    }) as unknown as typeof fetch;

    const adapter = createBkashHttpAdapter(mockFetch);
    const cfg = { appKey: 'k', appSecret: 's', username: 'u', password: 'p', sandbox: true };
    const created = await adapter.createPayment({
      intentId: 'int-1',
      amount: 50_000,
      currency: 'BDT',
      callbackURL: 'https://app.test/cb',
      payerReference: 'int-1',
      merchantInvoiceNumber: 'int-1',
      config: cfg,
    });
    expect(created.paymentID).toBe('PAY-HTTP-1');
    const executed = await adapter.executePayment({ paymentID: 'PAY-HTTP-1', config: cfg });
    const queried = await adapter.queryPayment({ paymentID: 'PAY-HTTP-1', config: cfg });
    expect(executed.amountPoisha).toBe(50_000);
    expect(queried.trxID).toBe('TRX-HTTP-1');
    expect(calls.every((u) => u.startsWith('https://tokenized.sandbox.bka.sh/v1.2.0-beta/'))).toBe(true);
  });
});

describe('bKash checkout lifecycle, webhooks, idempotency & invariants', () => {
  it('completes created -> pending -> execute -> query -> paid posting 1 entry + receipt and sanitizing secrets', async () => {
    const gateway: BkashGatewayAdapter = {
      createPayment: vi.fn(async (input) => {
        expect(input.config?.appKey).toBe('app-key-a');
        return {
          paymentID: 'PAY-LIFE-1',
          bkashURL: 'https://sandbox.bka.sh/checkout/PAY-LIFE-1',
          raw: { paymentID: 'PAY-LIFE-1', id_token: 'SECRET_TOKEN_DO_NOT_STORE' },
        };
      }),
      executePayment: vi.fn(async () => ({
        paymentID: 'PAY-LIFE-1',
        trxID: 'TRX-LIFE-1',
        transactionStatus: 'Completed',
        amountPoisha: 150_000,
        feePoisha: 0,
        raw: { paymentID: 'PAY-LIFE-1', trxID: 'TRX-LIFE-1', appSecret: 'SECRET_APP_SECRET' },
      })),
      queryPayment: vi.fn(async () => ({
        paymentID: 'PAY-LIFE-1',
        trxID: 'TRX-LIFE-1',
        transactionStatus: 'Completed',
        amountPoisha: 150_000,
        feePoisha: 0,
        raw: {
          paymentID: 'PAY-LIFE-1',
          trxID: 'TRX-LIFE-1',
          transactionStatus: 'Completed',
          amount: '1500.00',
          id_token: 'SECRET_TOKEN_2',
        },
      })),
    };

    const checkout = await createBkashCheckoutIntent(
      tA.cashierCtx,
      { db, client },
      {
        paymentMethodId: tA.bkashId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        subtypeId: tA.zakatSubtypeId,
        donorId: tA.donorId,
        payerMobile: '01712345678',
        amount: 150_000,
        callbackURL: 'https://app.arqamiq.test/bn/t/inst-a/callback',
      },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );

    expect(checkout.ok).toBe(true);
    if (!checkout.ok) return;
    expect(checkout.data.bkashURL).toBe('https://sandbox.bka.sh/checkout/PAY-LIFE-1');
    expect(checkout.data.intent.status).toBe('pending');
    expect(checkout.data.intent.providerRef).toBe('PAY-LIFE-1');
    expect(checkout.data.intent.payerMobile).toBe('+8801712345678');

    const body = JSON.stringify({ paymentID: 'PAY-LIFE-1', transactionStatus: 'Completed' });
    const sig = signBkashWebhookPayload(body, TEST_WEBHOOK_SECRET);
    const req = new Request('https://app.arqamiq.test/api/webhooks/bkash', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bkash-signature': sig },
      body,
    });

    const res = await handleBkashWebhook(req, { db, client }, { gateway, encryptionKey: TEST_ENC_KEY, now: NOW });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, replay: false });
    expect(gateway.executePayment).toHaveBeenCalledTimes(1);
    expect(gateway.queryPayment).toHaveBeenCalledTimes(1);

    const [intentRow] = await rows('SELECT * FROM payment_intents WHERE id = ?', [checkout.data.intentId]);
    expect(intentRow?.status).toBe('paid');
    expect(intentRow?.provider_txn_id).toBe('TRX-LIFE-1');
    expect(intentRow?.entry_id).toBeTruthy();
    expect(String(intentRow?.raw_payload)).not.toContain('SECRET_TOKEN');

    const entries = await rows('SELECT * FROM journal_entries WHERE idempotency_key = ?', [
      `pi:${checkout.data.intentId}`,
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.amount).toBe(150_000);
    expect(entries[0]?.status).toBe('posted');

    const receipts = await rows('SELECT * FROM receipts WHERE entry_id = ?', [entries[0]?.id]);
    expect(receipts).toHaveLength(1);
    expect(String(receipts[0]?.receipt_no)).toMatch(/^AQA-2026-\d{6}$/);

    const audits = await rows(
      "SELECT action FROM audit_logs WHERE entity_type = 'payment_intent' AND entity_id = ? ORDER BY created_at ASC",
      [checkout.data.intentId],
    );
    expect(audits.map((a) => a.action)).toEqual(['payment_intent.create', 'payment_intent.paid']);

    const [mobileAcc] = await rows(
      "SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND fund_id = ? AND type = 'asset_mobile' AND payment_method_id = ?",
      [tA.tenantId, tA.gfId, tA.bkashId],
    );
    const [incomeAcc] = await rows(
      "SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND fund_id = ? AND type = 'income' AND head_id = ?",
      [tA.tenantId, tA.gfId, tA.donHeadId],
    );
    expect(mobileAcc?.balance).toBe(150_000);
    expect(incomeAcc?.balance).toBe(-150_000);

    // Replay & out-of-order webhook are strict no-ops (1 journal entry only).
    const replayReq = new Request('https://app.arqamiq.test/api/webhooks/bkash', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bkash-signature': sig },
      body,
    });
    const replayRes = await handleBkashWebhook(
      replayReq,
      { db, client },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(replayRes.status).toBe(200);
    expect(await replayRes.json()).toEqual({ ok: true, replay: true });

    const outOfOrderBody = JSON.stringify({ paymentID: 'PAY-LIFE-1', transactionStatus: 'Initiated' });
    const outOfOrderSig = signBkashWebhookPayload(outOfOrderBody, TEST_WEBHOOK_SECRET);
    const outOfOrderReq = new Request('https://app.arqamiq.test/api/webhooks/bkash', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bkash-signature': outOfOrderSig },
      body: outOfOrderBody,
    });
    const outOfOrderRes = await handleBkashWebhook(
      outOfOrderReq,
      { db, client },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(outOfOrderRes.status).toBe(200);
    expect(await outOfOrderRes.json()).toEqual({ ok: true, replay: true });

    // Callback after webhook is also a strict no-op, and gateway was never called again.
    const cbReplay = await confirmBkashPayment(
      { db, client },
      { intentId: checkout.data.intentId, ctx: tA.cashierCtx },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(cbReplay.ok).toBe(true);
    if (cbReplay.ok) expect(cbReplay.data.replay).toBe(true);
    expect(gateway.executePayment).toHaveBeenCalledTimes(1);
    expect(gateway.queryPayment).toHaveBeenCalledTimes(1);

    const entriesAfter = await rows('SELECT * FROM journal_entries WHERE idempotency_key = ?', [
      `pi:${checkout.data.intentId}`,
    ]);
    expect(entriesAfter).toHaveLength(1);
  });

  it('never posts on redirect-only simulation when gateway execute/query is not Completed or amount mismatches', async () => {
    const gatewayInitiated: BkashGatewayAdapter = {
      createPayment: async () => ({
        paymentID: 'PAY-REDIR-1',
        bkashURL: 'https://sandbox.bka.sh/checkout/PAY-REDIR-1',
      }),
      executePayment: async () => ({
        paymentID: 'PAY-REDIR-1',
        trxID: null,
        transactionStatus: 'Initiated',
        amountPoisha: 75_000,
      }),
      queryPayment: async () => ({
        paymentID: 'PAY-REDIR-1',
        trxID: null,
        transactionStatus: 'Initiated',
        amountPoisha: 75_000,
      }),
    };

    const c1 = await createBkashCheckoutIntent(
      tA.cashierCtx,
      { db, client },
      {
        paymentMethodId: tA.bkashId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        amount: 75_000,
        callbackURL: 'https://app.arqamiq.test/cb',
      },
      { gateway: gatewayInitiated, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(c1.ok).toBe(true);
    if (!c1.ok) return;

    // Attacker simulates a callback redirect without server-side gateway completion.
    const cb1 = await confirmBkashPayment(
      { db, client },
      { intentId: c1.data.intentId, ctx: tA.cashierCtx },
      { gateway: gatewayInitiated, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(cb1).toEqual({ ok: false, code: 'PAYMENT_NOT_COMPLETED' });
    expect(await rows('SELECT * FROM journal_entries WHERE idempotency_key = ?', [`pi:${c1.data.intentId}`])).toHaveLength(
      0,
    );

    // Amount tampering detected by server-side queryPayment -> marks intent failed & posts nothing.
    const gatewayMismatch: BkashGatewayAdapter = {
      ...gatewayInitiated,
      executePayment: async () => ({
        paymentID: 'PAY-REDIR-1',
        trxID: 'TRX-MISMATCH',
        transactionStatus: 'Completed',
        amountPoisha: 100,
      }),
      queryPayment: async () => ({
        paymentID: 'PAY-REDIR-1',
        trxID: 'TRX-MISMATCH',
        transactionStatus: 'Completed',
        amountPoisha: 100,
      }),
    };
    const cbMismatch = await confirmBkashPayment(
      { db, client },
      { intentId: c1.data.intentId, ctx: tA.cashierCtx },
      { gateway: gatewayMismatch, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(cbMismatch).toEqual({ ok: false, code: 'PAYMENT_AMOUNT_MISMATCH' });
    const [failedIntent] = await rows('SELECT status, entry_id FROM payment_intents WHERE id = ?', [c1.data.intentId]);
    expect(failedIntent?.status).toBe('failed');
    expect(failedIntent?.entry_id).toBeNull();
    expect(await rows('SELECT * FROM journal_entries WHERE idempotency_key = ?', [`pi:${c1.data.intentId}`])).toHaveLength(
      0,
    );
  });

  it('rejects duplicate provider_txn_id (UNIQUE(provider, provider_txn_id)) within and across tenants', async () => {
    const dupGateway: BkashGatewayAdapter = {
      createPayment: async (input) => ({
        paymentID: `PAY-DUP-${input.intentId}`,
        bkashURL: `https://sandbox.bka.sh/checkout/${input.intentId}`,
      }),
      executePayment: async ({ paymentID }) => ({
        paymentID,
        trxID: 'TRX-LIFE-1', // already settled on Tenant A above!
        transactionStatus: 'Completed',
        amountPoisha: 25_000,
      }),
      queryPayment: async ({ paymentID }) => ({
        paymentID,
        trxID: 'TRX-LIFE-1',
        transactionStatus: 'Completed',
        amountPoisha: 25_000,
      }),
    };

    const cA2 = await createBkashCheckoutIntent(
      tA.cashierCtx,
      { db, client },
      {
        paymentMethodId: tA.bkashId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        amount: 25_000,
        callbackURL: 'https://app.arqamiq.test/cb',
      },
      { gateway: dupGateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(cA2.ok).toBe(true);
    if (!cA2.ok) return;

    const bodyA2 = JSON.stringify({ paymentID: cA2.data.paymentID });
    const resA2 = await handleBkashWebhook(
      new Request('https://app.arqamiq.test/api/webhooks/bkash', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-bkash-signature': signBkashWebhookPayload(bodyA2, TEST_WEBHOOK_SECRET),
        },
        body: bodyA2,
      }),
      { db, client },
      { gateway: dupGateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(resA2.status).toBe(409);
    expect(await resA2.json()).toEqual({ ok: false, code: 'PAYMENT_DUPLICATE_TXN' });
    expect(await rows('SELECT * FROM journal_entries WHERE idempotency_key = ?', [`pi:${cA2.data.intentId}`])).toHaveLength(
      0,
    );

    // Cross-tenant duplicate trxID must also fail via pi_provider_txn_uq without posting.
    const cB = await createBkashCheckoutIntent(
      tB.cashierCtx,
      { db, client },
      {
        paymentMethodId: tB.bkashId,
        fundId: tB.gfId,
        headId: tB.donHeadId,
        amount: 25_000,
        callbackURL: 'https://app.arqamiq.test/cb',
      },
      { gateway: dupGateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(cB.ok).toBe(true);
    if (!cB.ok) return;

    const bodyB = JSON.stringify({ paymentID: cB.data.paymentID });
    const resB = await handleBkashWebhook(
      new Request('https://app.arqamiq.test/api/webhooks/bkash', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-bkash-signature': signBkashWebhookPayload(bodyB, TEST_WEBHOOK_SECRET),
        },
        body: bodyB,
      }),
      { db, client },
      { gateway: dupGateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(resB.status).toBe(409);
    expect(await resB.json()).toEqual({ ok: false, code: 'PAYMENT_DUPLICATE_TXN' });
    expect(await rows('SELECT * FROM journal_entries WHERE idempotency_key = ?', [`pi:${cB.data.intentId}`])).toHaveLength(
      0,
    );
  });

  it('rejects invalid signatures (401) and malformed payloads (400) with zero gateway calls or error leakage', async () => {
    const gateway: BkashGatewayAdapter = {
      createPayment: async () => ({ paymentID: 'PAY-SIG-1', bkashURL: 'https://sandbox.bka.sh/checkout/PAY-SIG-1' }),
      executePayment: vi.fn(async () => ({
        paymentID: 'PAY-SIG-1',
        trxID: 'TRX-SIG-1',
        transactionStatus: 'Completed',
        amountPoisha: 10_000,
      })),
      queryPayment: vi.fn(async () => ({
        paymentID: 'PAY-SIG-1',
        trxID: 'TRX-SIG-1',
        transactionStatus: 'Completed',
        amountPoisha: 10_000,
      })),
    };

    const created = await createBkashCheckoutIntent(
      tA.cashierCtx,
      { db, client },
      {
        paymentMethodId: tA.bkashId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        amount: 10_000,
        callbackURL: 'https://app.arqamiq.test/cb',
      },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(created.ok).toBe(true);

    const body = JSON.stringify({ paymentID: 'PAY-SIG-1' });
    const missingSigRes = await handleBkashWebhook(
      new Request('https://app.arqamiq.test/api/webhooks/bkash', { method: 'POST', body }),
      { db, client },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(missingSigRes.status).toBe(401);
    expect(await missingSigRes.json()).toEqual({ ok: false, code: 'PAYMENT_SIGNATURE_INVALID' });

    const badSigRes = await handleBkashWebhook(
      new Request('https://app.arqamiq.test/api/webhooks/bkash', {
        method: 'POST',
        headers: { 'x-bkash-signature': 'deadbeef'.repeat(8) },
        body,
      }),
      { db, client },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(badSigRes.status).toBe(401);
    expect(await badSigRes.json()).toEqual({ ok: false, code: 'PAYMENT_SIGNATURE_INVALID' });

    const malformedRes = await handleBkashWebhook(
      new Request('https://app.arqamiq.test/api/webhooks/bkash', {
        method: 'POST',
        headers: { 'x-bkash-signature': 'a'.repeat(64) },
        body: '{not-json',
      }),
      { db, client },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(malformedRes.status).toBe(400);
    expect(await malformedRes.json()).toEqual({ ok: false, code: 'INVALID_INPUT' });

    expect(gateway.executePayment).not.toHaveBeenCalled();
    expect(gateway.queryPayment).not.toHaveBeenCalled();
  });

  it('posts gross income plus settlement GATEWAY_FEE expense when fee > 0', async () => {
    const gateway: BkashGatewayAdapter = {
      createPayment: async () => ({ paymentID: 'PAY-FEE-1', bkashURL: 'https://sandbox.bka.sh/checkout/PAY-FEE-1' }),
      executePayment: async () => ({
        paymentID: 'PAY-FEE-1',
        trxID: 'TRX-FEE-1',
        transactionStatus: 'Completed',
        amountPoisha: 100_000,
        feePoisha: 1_850,
      }),
      queryPayment: async () => ({
        paymentID: 'PAY-FEE-1',
        trxID: 'TRX-FEE-1',
        transactionStatus: 'Completed',
        amountPoisha: 100_000,
        feePoisha: 1_850,
      }),
    };

    const created = await createBkashCheckoutIntent(
      tB.cashierCtx,
      { db, client },
      {
        paymentMethodId: tB.bkashId,
        fundId: tB.gfId,
        headId: tB.donHeadId,
        amount: 100_000,
        callbackURL: 'https://app.arqamiq.test/cb',
      },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const body = JSON.stringify({ paymentID: 'PAY-FEE-1' });
    const res = await handleBkashWebhook(
      new Request('https://app.arqamiq.test/api/webhooks/bkash', {
        method: 'POST',
        headers: { 'x-bkash-signature': signBkashWebhookPayload(body, TEST_WEBHOOK_SECRET) },
        body,
      }),
      { db, client },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, replay: false });

    const [incomeEntry] = await rows('SELECT * FROM journal_entries WHERE idempotency_key = ?', [
      `pi:${created.data.intentId}`,
    ]);
    const [feeEntry] = await rows('SELECT * FROM journal_entries WHERE idempotency_key = ?', [
      `pi-fee:${created.data.intentId}`,
    ]);
    expect(incomeEntry?.type).toBe('income');
    expect(incomeEntry?.amount).toBe(100_000);
    expect(feeEntry?.type).toBe('expense');
    expect(feeEntry?.head_id).toBe(tB.gatewayFeeHeadId);
    expect(feeEntry?.amount).toBe(1_850);

    const [mobileAcc] = await rows(
      "SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND fund_id = ? AND type = 'asset_mobile' AND payment_method_id = ?",
      [tB.tenantId, tB.gfId, tB.bkashId],
    );
    const [feeAcc] = await rows(
      "SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND fund_id = ? AND type = 'expense' AND head_id = ?",
      [tB.tenantId, tB.gfId, tB.gatewayFeeHeadId],
    );
    const [trial] = await rows('SELECT COALESCE(SUM(balance), 0) AS total FROM ledger_accounts WHERE tenant_id = ?', [
      tB.tenantId,
    ]);
    expect(mobileAcc?.balance).toBe(98_150);
    expect(feeAcc?.balance).toBe(1_850);
    expect(trial?.total).toBe(0);
  });

  it('enforces cross-tenant isolation, collector scope, and suspended tenant blocking', async () => {
    const gateway: BkashGatewayAdapter = {
      createPayment: async () => ({ paymentID: 'PAY-ISO-1', bkashURL: 'https://sandbox.bka.sh/checkout/PAY-ISO-1' }),
      executePayment: async () => ({
        paymentID: 'PAY-ISO-1',
        trxID: 'TRX-ISO-1',
        transactionStatus: 'Completed',
        amountPoisha: 20_000,
      }),
      queryPayment: async () => ({
        paymentID: 'PAY-ISO-1',
        trxID: 'TRX-ISO-1',
        transactionStatus: 'Completed',
        amountPoisha: 20_000,
      }),
    };

    // Tenant B cannot reference Tenant A's payment method, fund, head, donor, or pledge.
    const crossPm = await createBkashCheckoutIntent(
      tB.adminCtx,
      { db, client },
      {
        paymentMethodId: tA.bkashId,
        fundId: tB.gfId,
        headId: tB.donHeadId,
        amount: 20_000,
        callbackURL: 'https://app.arqamiq.test/cb',
      },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(crossPm).toEqual({ ok: false, code: 'NOT_FOUND' });

    const crossFund = await createBkashCheckoutIntent(
      tB.adminCtx,
      { db, client },
      {
        paymentMethodId: tB.bkashId,
        fundId: tA.gfId,
        headId: tB.donHeadId,
        amount: 20_000,
        callbackURL: 'https://app.arqamiq.test/cb',
      },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(crossFund).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Collector on Tenant A cannot use unassigned head OFFICE_INCOME.
    const collForbidden = await createBkashCheckoutIntent(
      tA.collectorCtx,
      { db, client },
      {
        paymentMethodId: tA.bkashId,
        fundId: tA.gfId,
        headId: tA.officeHeadId,
        amount: 20_000,
        callbackURL: 'https://app.arqamiq.test/cb',
      },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(collForbidden).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Collector CAN initiate for assigned DONATION head, and Tenant B cannot confirm it.
    const collAllowed = await createBkashCheckoutIntent(
      tA.collectorCtx,
      { db, client },
      {
        paymentMethodId: tA.bkashId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        pledgeId: tA.pledgeId,
        amount: 20_000,
        callbackURL: 'https://app.arqamiq.test/cb',
      },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(collAllowed.ok).toBe(true);
    if (!collAllowed.ok) return;

    const crossConfirm = await confirmBkashPayment(
      { db, client },
      { intentId: collAllowed.data.intentId, ctx: tB.adminCtx },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(crossConfirm).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Suspended tenant blocks webhook confirmation.
    await exec("UPDATE tenants SET status = 'suspended' WHERE id = ?", [tA.tenantId]);
    try {
      const body = JSON.stringify({ paymentID: collAllowed.data.paymentID });
      const suspRes = await handleBkashWebhook(
        new Request('https://app.arqamiq.test/api/webhooks/bkash', {
          method: 'POST',
          headers: { 'x-bkash-signature': signBkashWebhookPayload(body, TEST_WEBHOOK_SECRET) },
          body,
        }),
        { db, client },
        { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
      );
      expect(suspRes.status).toBe(422);
      expect(await suspRes.json()).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });
    } finally {
      await exec("UPDATE tenants SET status = 'active' WHERE id = ?", [tA.tenantId]);
    }
  });
});

describe('donor bKash checkout and confirmed-unposted recovery', () => {
  it('validates redirect URL safety and enforces checkoutEnabled activation', async () => {
    expect(isSafeBkashRedirectUrl('https://tokenized.sandbox.bka.sh/pay/123')).toBe(true);
    expect(isSafeBkashRedirectUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeBkashRedirectUrl('http://evil.example/pay')).toBe(false);
    expect(isSafeBkashRedirectUrl('http://127.0.0.1:4000/mock')).toBe(false);
    expect(isSafeBkashRedirectUrl('http://127.0.0.1:4000/mock', 'http://127.0.0.1:4000')).toBe(true);

    const ts = NOW.getTime();
    await exec("UPDATE donors SET pin_hash = 'scrypt$test' WHERE id = ?", [tA.donorId]);
    const sessionId = 'ds-donor-bkash-1';
    await exec(
      'INSERT INTO donor_sessions (id,donor_id,token_hash,expires_at,ip_address,created_at) VALUES (?,?,?,?,?,?)',
      [sessionId, tA.donorId, 'hash-ds-donor-bkash-1', ts + 3_600_000, '127.0.0.1', ts],
    );

    // tA.bkashId has checkoutEnabled=false by default: hidden from donor portal and rejected on checkout.
    const disabledPortal = await getDonorBkashPortalData(db, tA.tenantId, tA.donorId, TEST_ENC_KEY);
    expect(disabledPortal.methods).toEqual([]);

    const gateway: BkashGatewayAdapter = {
      createPayment: vi.fn(async () => ({
        paymentID: 'PAY-DISABLED',
        bkashURL: 'https://sandbox.bka.sh/pay/disabled',
      })),
      executePayment: vi.fn(),
      queryPayment: vi.fn(),
    };

    const disabledRes = await createDonorBkashCheckout(
      { db, client },
      { sessionId, tenant: { id: tA.tenantId }, donor: { id: tA.donorId } },
      {
        paymentMethodId: tA.bkashId,
        fundId: tA.gfId,
        headId: tA.donHeadId,
        amount: 50_000,
        locale: 'bn',
      },
      { origin: 'https://app.arqamiq.test', gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(disabledRes).toEqual({ ok: false, code: 'PAYMENT_CONFIG_ERROR' });
    expect(gateway.createPayment).not.toHaveBeenCalled();
  });

  it('supports donor checkout, donorScope isolation, cancel query-only path, and PERIOD_LOCKED recovery', async () => {
    const ts = NOW.getTime();
    const enabledPmId = 'pm-a-bkash-donor-enabled';
    const enabledConfig = encryptSecretJson(
      {
        appKey: 'app-key-donor',
        appSecret: 'app-secret-donor',
        username: 'user-donor',
        password: 'pass-donor',
        sandbox: true,
        checkoutEnabled: true,
      },
      TEST_ENC_KEY,
    );
    await exec(
      'INSERT INTO payment_methods (id,tenant_id,type,label,account_number,config_encrypted,is_active,created_at) VALUES (?,?,?,?,?,?,1,?)',
      [enabledPmId, tA.tenantId, 'bkash', 'bKash Donor Checkout', '01711000999', enabledConfig, ts],
    );

    const sessionId = 'ds-donor-bkash-2';
    await exec("UPDATE donors SET pin_hash = 'scrypt$test' WHERE id = ?", [tA.donorId]);
    await exec(
      'INSERT INTO donor_sessions (id,donor_id,token_hash,expires_at,ip_address,created_at) VALUES (?,?,?,?,?,?)',
      [sessionId, tA.donorId, 'hash-ds-donor-bkash-2', ts + 3_600_000, '127.0.0.1', ts],
    );

    const portalBefore = await getDonorBkashPortalData(db, tA.tenantId, tA.donorId, TEST_ENC_KEY);
    expect(portalBefore.methods.some((m) => m.id === enabledPmId)).toBe(true);
    expect(JSON.stringify(portalBefore)).not.toContain('app-secret-donor');

    let seq = 0;
    const createPayment = vi.fn(async (inp: Parameters<BkashGatewayAdapter['createPayment']>[0]) => {
      seq += 1;
      return {
        paymentID: `PAY-DONOR-${seq}`,
        bkashURL: `https://sandbox.bka.sh/pay/PAY-DONOR-${seq}`,
        raw: { callbackURL: inp.callbackURL },
      };
    });
    const executePayment = vi.fn(async ({ paymentID }: { paymentID: string }) => ({
      paymentID,
      trxID: `TRX-${paymentID}`,
      transactionStatus: 'Completed',
      amountPoisha: 40_000,
      feePoisha: 700,
      raw: { paymentID, trxID: `TRX-${paymentID}`, transactionStatus: 'Completed' },
    }));
    const queryPayment = vi.fn(async ({ paymentID }: { paymentID: string }) => {
      if (paymentID === 'PAY-DONOR-1') {
        return {
          paymentID,
          trxID: null,
          transactionStatus: 'Cancelled',
          amountPoisha: 40_000,
          feePoisha: 0,
          raw: { paymentID, transactionStatus: 'Cancelled' },
        };
      }
      return {
        paymentID,
        trxID: `TRX-${paymentID}`,
        transactionStatus: 'Completed',
        amountPoisha: 40_000,
        feePoisha: 700,
        raw: { paymentID, trxID: `TRX-${paymentID}`, transactionStatus: 'Completed' },
      };
    });
    const gateway: BkashGatewayAdapter = { createPayment, executePayment, queryPayment };

    // 1. Cancel hint calls queryPayment only and marks intent cancelled.
    const cancelCheckout = await createDonorBkashCheckout(
      { db, client },
      { sessionId, tenant: { id: tA.tenantId }, donor: { id: tA.donorId } },
      { paymentMethodId: enabledPmId, fundId: tA.gfId, headId: tA.donHeadId, amount: 40_000, locale: 'en' },
      { origin: 'https://app.arqamiq.test', gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(cancelCheckout.ok).toBe(true);
    if (!cancelCheckout.ok) return;

    // Cross-donor/cross-tenant donorScope must return NOT_FOUND.
    const wrongDonor = await confirmBkashPayment(
      { db, client },
      {
        intentId: cancelCheckout.data.intentId,
        paymentID: cancelCheckout.data.paymentID,
        donorScope: { tenantId: tA.tenantId, donorId: 'other-donor' },
        hintStatus: 'cancel',
      },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(wrongDonor).toEqual({ ok: false, code: 'NOT_FOUND' });

    const cancelConfirm = await confirmBkashPayment(
      { db, client },
      {
        intentId: cancelCheckout.data.intentId,
        paymentID: cancelCheckout.data.paymentID,
        donorScope: { tenantId: tA.tenantId, donorId: tA.donorId },
        hintStatus: 'cancel',
      },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(cancelConfirm).toEqual({ ok: false, code: 'PAYMENT_NOT_COMPLETED' });
    expect(executePayment).not.toHaveBeenCalled();

    // 2. Confirmed-but-unposted recovery when period is locked, then operator retry after unlock.
    const recCheckout = await createDonorBkashCheckout(
      { db, client },
      { sessionId, tenant: { id: tA.tenantId }, donor: { id: tA.donorId } },
      { paymentMethodId: enabledPmId, fundId: tA.gfId, headId: tA.donHeadId, amount: 40_000, locale: 'bn' },
      { origin: 'https://app.arqamiq.test', gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(recCheckout.ok).toBe(true);
    if (!recCheckout.ok) return;

    await exec(
      'INSERT INTO period_locks (tenant_id,period,locked_by,locked_at) VALUES (?,?,?,?)',
      [tA.tenantId, '2026-11', tA.adminCtx.user.id, ts],
    );

    const lockedConfirm = await confirmBkashPayment(
      { db, client },
      {
        intentId: recCheckout.data.intentId,
        paymentID: recCheckout.data.paymentID,
        donorScope: { tenantId: tA.tenantId, donorId: tA.donorId },
        hintStatus: 'success',
      },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(lockedConfirm).toEqual({ ok: false, code: 'PERIOD_LOCKED' });
    expect(executePayment).toHaveBeenCalledTimes(1);

    const [unpostedIntent] = await rows(
      'SELECT status, provider_txn_id, entry_id, raw_payload FROM payment_intents WHERE id = ?',
      [recCheckout.data.intentId],
    );
    expect(unpostedIntent?.status).toBe('pending');
    expect(unpostedIntent?.provider_txn_id).toBe(`TRX-${recCheckout.data.paymentID}`);
    expect(unpostedIntent?.entry_id).toBeNull();
    const rawObj = JSON.parse(String(unpostedIntent?.raw_payload)) as Record<string, unknown>;
    expect(rawObj.lastPostError).toBe('PERIOD_LOCKED');
    expect((rawObj.providerConfirmation as Record<string, unknown>)?.trxID).toBe(`TRX-${recCheckout.data.paymentID}`);

    const portalPending = await getDonorBkashPortalData(db, tA.tenantId, tA.donorId, TEST_ENC_KEY);
    const pendingDto = portalPending.intents.find((i) => i.id === recCheckout.data.intentId);
    expect(pendingDto?.recoveryPending).toBe(true);
    expect(pendingDto?.lastPostError).toBe('PERIOD_LOCKED');

    // Unlock period and retry as cashier: must NOT call executePayment again, must post exactly once.
    await exec('DELETE FROM period_locks WHERE tenant_id = ? AND period = ?', [
      tA.tenantId,
      '2026-11',
    ]);

    const recovered = await confirmBkashPayment(
      { db, client },
      { intentId: recCheckout.data.intentId, ctx: tA.cashierCtx },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.data.replay).toBe(false);
    expect(recovered.data.entry?.amount).toBe(40_000);
    expect(recovered.data.feeEntry?.amount).toBe(700);
    expect(recovered.data.receipt?.receiptNo).toMatch(/^AQA-2026-/);
    expect(executePayment).toHaveBeenCalledTimes(1);

    // Duplicate retry is a strict no-op.
    const dupRetry = await confirmBkashPayment(
      { db, client },
      { intentId: recCheckout.data.intentId, ctx: tA.cashierCtx },
      { gateway, encryptionKey: TEST_ENC_KEY, now: NOW },
    );
    expect(dupRetry.ok).toBe(true);
    if (dupRetry.ok) expect(dupRetry.data.replay).toBe(true);

    const postedEntries = await rows(
      'SELECT id FROM journal_entries WHERE tenant_id = ? AND idempotency_key IN (?, ?)',
      [tA.tenantId, `pi:${recCheckout.data.intentId}`, `pi-fee:${recCheckout.data.intentId}`],
    );
    expect(postedEntries).toHaveLength(2);
  });
});

import { decryptSecretJson } from '@/server/payments/crypto';
/**
 * Integration tests for P5-S01 master data management:
 * - Funds, heads, sub-types, payment methods CRUD + before/after audit
 * - D13 restricted-flag freeze (FUND_CHANGE_BLOCKED on used or reversed funds; allowed on empty funds)
 * - Deactivated head hidden from entry options while transaction history stays intact
 * - System heads protected (SYSTEM_HEAD_FORBIDDEN), configEncrypted never exposed
 * - RBAC (inst_admin only), suspended tenant fail-closed, tenant isolation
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
import { postEntry } from '@/server/ledger/post';
import { reverseEntry } from '@/server/ledger/reverse';
import { listTransactions } from '@/server/ledger/transactions';
import { getEntryFormOptions } from '@/server/reports/entry-options';
import {
  createFund,
  createHead,
  createPaymentMethod,
  createSubtype,
  getMasterData,
  toggleFundActive,
  toggleHeadActive,
  togglePaymentMethodActive,
  toggleSubtypeActive,
  updateFund,
  updateHead,
  updatePaymentMethod,
  updateSubtype,
} from './service';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;

let adminA: Ctx;
let cashierA: Ctx;
let collectorA: Ctx;
let adminB: Ctx;
let suspendedAdmin: Ctx;

let tenantAId: string;
let tenantBId: string;
let cashAId: string;
let gfAId: string;
let mfAId: string;
let donHeadAId: string;

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-settings-'));
  client = createClient({ url: `file:${path.join(dir, 's.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });

  const ts = Date.now();
  const uAdmA: CtxUser = { id: 'u-s-admA', name: 'Admin A', mobile: null, email: 'admA@x.com', locale: 'bn' };
  const uCashA: CtxUser = { id: 'u-s-cashA', name: 'Cashier A', mobile: null, email: 'cashA@x.com', locale: 'bn' };
  const uColA: CtxUser = { id: 'u-s-colA', name: 'Collector A', mobile: null, email: 'colA@x.com', locale: 'bn' };
  const uAdmB: CtxUser = { id: 'u-s-admB', name: 'Admin B', mobile: null, email: 'admB@x.com', locale: 'bn' };

  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?),(?,?,?,0,1,?,?),(?,?,?,0,1,?,?),(?,?,?,0,1,?,?)',
    [
      uAdmA.id, uAdmA.name, uAdmA.email, ts, ts,
      uCashA.id, uCashA.name, uCashA.email, ts, ts,
      uColA.id, uColA.name, uColA.email, ts, ts,
      uAdmB.id, uAdmB.name, uAdmB.email, ts, ts,
    ],
  );

  tenantAId = 'ten-set-A';
  tenantBId = 'ten-set-B';
  const suspId = 'ten-set-S';

  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?)',
    [
      tenantAId, 'set-a', 'Set A', '+8801700000001', 'Dhaka', 'active', uAdmA.id, ts, ts,
      tenantBId, 'set-b', 'Set B', '+8801700000002', 'Dhaka', 'active', uAdmB.id, ts, ts,
      suspId, 'set-s', 'Set S', '+8801700000003', 'Dhaka', 'suspended', uAdmA.id, ts, ts,
    ],
  );

  await seedTenant(db, tenantAId);
  await seedTenant(db, tenantBId);
  await seedTenant(db, suspId);

  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      'm-s-admA', tenantAId, uAdmA.id, 'inst_admin', 'active', ts, ts,
      'm-s-cashA', tenantAId, uCashA.id, 'cashier', 'active', ts, ts,
      'm-s-colA', tenantAId, uColA.id, 'collector', 'active', ts, ts,
      'm-s-admB', tenantBId, uAdmB.id, 'inst_admin', 'active', ts, ts,
      'm-s-admS', suspId, uAdmA.id, 'inst_admin', 'active', ts, ts,
    ],
  );

  const fsA = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantAId]);
  gfAId = String(fsA.find((f) => f.code === 'GF')!.id);
  mfAId = String(fsA.find((f) => f.code === 'MF')!.id);
  const [pmCash] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantAId]);
  cashAId = String(pmCash!.id);
  const hsA = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantAId]);
  donHeadAId = String(hsA.find((h) => h.code === 'DONATION')!.id);

  adminA = (await resolveCtx(db, uAdmA, 'set-a'))!;
  cashierA = (await resolveCtx(db, uCashA, 'set-a'))!;
  collectorA = (await resolveCtx(db, uColA, 'set-a'))!;
  adminB = (await resolveCtx(db, uAdmB, 'set-b'))!;
  suspendedAdmin = (await resolveCtx(db, uAdmA, 'set-s'))!;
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

describe('P5-S01 settings: funds & D13 restricted guard', () => {
  it('creates, edits (empty fund flips isRestricted freely), and audits before/after', async () => {
    const created = await createFund(adminA, { db, client }, {
      code: ' bldg ',
      name: 'Building Fund',
      nameBn: 'নির্মাণ তহবিল',
      isRestricted: false,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.data.code).toBe('BLDG');
    expect(created.data.restrictionLocked).toBe(false);

    // Flip empty fund to restricted and back
    const flipOn = await updateFund(adminA, { db, client }, {
      id: created.data.id,
      name: 'Building Zakat',
      nameBn: 'নির্মাণ যাকাত',
      isRestricted: true,
    });
    expect(flipOn.ok).toBe(true);
    if (!flipOn.ok) return;
    expect(flipOn.data.isRestricted).toBe(true);

    const flipOff = await updateFund(adminA, { db, client }, {
      id: created.data.id,
      name: 'Building Fund',
      nameBn: 'নির্মাণ তহবিল',
      isRestricted: false,
    });
    expect(flipOff.ok).toBe(true);

    const audits = await rows(
      "SELECT action, before, after FROM audit_logs WHERE tenant_id = ? AND entity_id = ? ORDER BY created_at ASC",
      [tenantAId, created.data.id],
    );
    expect(audits.map((a) => a.action)).toEqual(['fund.create', 'fund.update', 'fund.update']);
    expect(JSON.parse(String(audits[1]!.before))).toMatchObject({ isRestricted: false, name: 'Building Fund' });
    expect(JSON.parse(String(audits[1]!.after))).toMatchObject({ isRestricted: true, name: 'Building Zakat' });
  });

  it('rejects duplicate code in same tenant but allows same code in tenant B', async () => {
    const dup = await createFund(adminA, { db, client }, {
      code: 'BLDG',
      name: 'Dup',
      isRestricted: false,
    });
    expect(dup).toEqual({ ok: false, code: 'DUPLICATE_CODE' });

    const otherTenant = await createFund(adminB, { db, client }, {
      code: 'BLDG',
      name: 'Building B',
      isRestricted: false,
    });
    expect(otherTenant.ok).toBe(true);
  });

  it('blocks flipping isRestricted once a fund has entries (FUND_CHANGE_BLOCKED), even after reversal, while same-flag edit succeeds', async () => {
    const resFund = await createFund(adminA, { db, client }, {
      code: 'ZAKAT_LOCK',
      name: 'Zakat Lock',
      nameBn: 'যাকাত লক',
      isRestricted: true,
    });
    expect(resFund.ok).toBe(true);
    if (!resFund.ok) return;
    const fundId = resFund.data.id;

    // Post an income entry to this fund
    const post = await postEntry(adminA, { db, client }, {
      type: 'income',
      fundId,
      headId: donHeadAId,
      paymentMethodId: cashAId,
      amount: 100_000,
      entryDate: '2026-11-27',
      idempotencyKey: '01JBSET0000000000000000001',
    }, { now: new Date('2026-11-27T06:00:00Z') });
    expect(post.ok).toBe(true);
    if (!post.ok) return;

    const masterBefore = await getMasterData(adminA, { db, client });
    const dto = masterBefore.funds.find((f) => f.id === fundId);
    expect(dto?.restrictionLocked).toBe(true);

    // Attempt to unrestrict -> blocked by DB trigger & mapped to FUND_CHANGE_BLOCKED
    const blocked = await updateFund(adminA, { db, client }, {
      id: fundId,
      name: 'Zakat Lock Hijack',
      nameBn: 'যাকাত লক',
      isRestricted: false,
    });
    expect(blocked).toEqual({ ok: false, code: 'FUND_CHANGE_BLOCKED' });
    const [dbFund] = await rows('SELECT name, is_restricted FROM funds WHERE id = ?', [fundId]);
    expect(dbFund).toMatchObject({ name: 'Zakat Lock', is_restricted: 1 });

    // Re-saving same isRestricted=true succeeds
    const sameFlag = await updateFund(adminA, { db, client }, {
      id: fundId,
      name: 'Zakat Special',
      nameBn: 'বিশেষ যাকাত',
      isRestricted: true,
    });
    expect(sameFlag.ok).toBe(true);
    if (sameFlag.ok) {
      expect(sameFlag.data.restrictionLocked).toBe(true);
      expect(sameFlag.data.name).toBe('Zakat Special');
    }

    // Reverse the entry -> fund remains permanently locked
    const rev = await reverseEntry(adminA, { db, client }, {
      entryId: post.data.entry.id,
      reason: 'Testing fund lock after reversal',
      idempotencyKey: '01JBSET0000000000000000002',
    }, { now: new Date('2026-11-27T06:00:00Z') });
    expect(rev.ok).toBe(true);

    const stillBlocked = await updateFund(adminA, { db, client }, {
      id: fundId,
      name: 'Zakat Special',
      isRestricted: false,
    });
    expect(stillBlocked).toEqual({ ok: false, code: 'FUND_CHANGE_BLOCKED' });
  });

  it('soft-deactivates a fund and blocks deactivating the last active fund', async () => {
    const extra = await createFund(adminA, { db, client }, {
      code: 'TEMP_F',
      name: 'Temp Fund',
      isRestricted: false,
    });
    expect(extra.ok).toBe(true);
    if (!extra.ok) return;

    const deact = await toggleFundActive(adminA, { db, client }, { id: extra.data.id, isActive: false });
    expect(deact.ok).toBe(true);
    if (deact.ok) expect(deact.data.isActive).toBe(false);

    // Tenant B has GF, MF, FF, BLDG -> deactivate all except one, then last fails
    const masterB = await getMasterData(adminB, { db, client });
    const activeB = masterB.funds.filter((f) => f.isActive);
    for (const f of activeB.slice(0, -1)) {
      const r = await toggleFundActive(adminB, { db, client }, { id: f.id, isActive: false });
      expect(r.ok).toBe(true);
    }
    const last = activeB[activeB.length - 1]!;
    expect(await toggleFundActive(adminB, { db, client }, { id: last.id, isActive: false })).toEqual({
      ok: false,
      code: 'LAST_ACTIVE_FUND',
    });
  });
});

describe('P5-S01 settings: heads, sub-types, entry-form hiding & system head protection', () => {
  it('manages heads & subtypes, hides deactivated head from entry form while keeping history', async () => {
    const headRes = await createHead(adminA, { db, client }, {
      kind: 'income',
      code: 'TUITION',
      name: 'Tuition Fee',
      nameBn: 'টিউশন ফি',
      scope: 'fund',
      fundIds: [gfAId],
    });
    expect(headRes.ok).toBe(true);
    if (!headRes.ok) return;
    expect(headRes.data.scope).toBe('fund');
    expect(headRes.data.allowedFundIds).toEqual([gfAId]);

    const subRes = await createSubtype(adminA, { db, client }, {
      headId: headRes.data.id,
      code: 'MONTHLY',
      name: 'Monthly',
      nameBn: 'মাসিক',
    });
    expect(subRes.ok).toBe(true);
    if (!subRes.ok) return;

    // Post an entry with this head + subtype
    const posted = await postEntry(adminA, { db, client }, {
      type: 'income',
      fundId: gfAId,
      headId: headRes.data.id,
      subtypeId: subRes.data.id,
      paymentMethodId: cashAId,
      amount: 50_000,
      entryDate: '2026-11-27',
      idempotencyKey: '01JBSET0000000000000000003',
    }, { now: new Date('2026-11-27T06:00:00Z') });
    expect(posted.ok).toBe(true);

    // Edit head to global scope + update subtype
    const headUpd = await updateHead(adminA, { db, client }, {
      id: headRes.data.id,
      name: 'Tuition & Coaching',
      nameBn: 'টিউশন ও কোচিং',
      scope: 'global',
      fundIds: [],
    });
    expect(headUpd.ok).toBe(true);
    if (headUpd.ok) {
      expect(headUpd.data.scope).toBe('global');
      expect(headUpd.data.allowedFundIds).toEqual([]);
    }

    const subUpd = await updateSubtype(adminA, { db, client }, {
      id: subRes.data.id,
      name: 'Monthly Fee',
      nameBn: 'মাসিক বেতন',
    });
    expect(subUpd.ok).toBe(true);

    // Active head appears in entry options
    const optsBefore = await getEntryFormOptions(adminA, { db, client }, 'bn');
    expect(optsBefore.heads.some((h) => h.id === headRes.data.id)).toBe(true);
    expect(optsBefore.subtypes.some((s) => s.id === subRes.data.id)).toBe(true);

    // Deactivate subtype & head -> hidden from entry options, history stays intact
    const subOff = await toggleSubtypeActive(adminA, { db, client }, { id: subRes.data.id, isActive: false });
    expect(subOff.ok).toBe(true);
    const headOff = await toggleHeadActive(adminA, { db, client }, { id: headRes.data.id, isActive: false });
    expect(headOff.ok).toBe(true);

    const optsAfter = await getEntryFormOptions(adminA, { db, client }, 'bn');
    expect(optsAfter.heads.some((h) => h.id === headRes.data.id)).toBe(false);
    expect(optsAfter.subtypes.some((s) => s.id === subRes.data.id)).toBe(false);

    const txPage = await listTransactions(adminA, { db, client }, { headId: headRes.data.id });
    expect(txPage.ok).toBe(true);
    if (txPage.ok) {
      expect(txPage.data.items).toHaveLength(1);
      expect(txPage.data.items[0]?.headNameBn).toBe('টিউশন ও কোচিং');
    }
  });

  it('protects system heads from display and mutation (SYSTEM_HEAD_FORBIDDEN)', async () => {
    const master = await getMasterData(adminA, { db, client });
    expect(master.heads.some((h) => h.code === 'GOODS_GAIN')).toBe(false);

    const [sysHead] = await rows("SELECT id FROM heads WHERE tenant_id = ? AND code = 'GOODS_GAIN'", [tenantAId]);
    const sysId = String(sysHead!.id);

    expect(await updateHead(adminA, { db, client }, { id: sysId, name: 'Hack', scope: 'global', fundIds: [] })).toEqual({
      ok: false,
      code: 'SYSTEM_HEAD_FORBIDDEN',
    });
    expect(await toggleHeadActive(adminA, { db, client }, { id: sysId, isActive: false })).toEqual({
      ok: false,
      code: 'SYSTEM_HEAD_FORBIDDEN',
    });
    expect(await createSubtype(adminA, { db, client }, { headId: sysId, code: 'S1', name: 'Sub' })).toEqual({
      ok: false,
      code: 'SYSTEM_HEAD_FORBIDDEN',
    });
  });

  it('rejects fund-scoped head without fundIds and Unicode whitespace-only names', async () => {
    const noFunds = await createHead(adminA, { db, client }, {
      kind: 'expense',
      code: 'BAD_SCOPE',
      name: 'Bad Scope',
      scope: 'fund',
      fundIds: [],
    });
    expect(noFunds.ok).toBe(false);
    if (!noFunds.ok) expect(noFunds.code).toBe('INVALID_INPUT');

    const blankName = await createFund(adminA, { db, client }, {
      code: 'WS_TEST',
      name: '\u00A0\u200B\t',
      isRestricted: false,
    });
    expect(blankName.ok).toBe(false);
    if (!blankName.ok) expect(blankName.code).toBe('INVALID_INPUT');
  });
});

describe('P5-S01 settings: payment methods, secrets, RBAC, tenancy & suspension', () => {
  it('stores bKash merchant credentials encrypted without exposing them or altering regular methods', async () => {
    const previous = process.env.ENCRYPTION_KEY;
    const encryptionKey = Buffer.alloc(32, 7).toString('base64');
    process.env.ENCRYPTION_KEY = encryptionKey;
    const merchant = { appKey: 'merchant-app-key', appSecret: 'merchant-app-secret', username: 'merchant-user', password: 'merchant-password' };
    try {
      const created = await createPaymentMethod(adminA, { db, client }, {
        type: 'bkash', label: 'Configured bKash', bkashMerchant: merchant,
      });
      if (!created.ok) throw new Error(created.code);
      expect(created.data.hasBkashMerchant).toBe(true);
      expect(created.data.bkashCheckoutEnabled).toBe(false);
      const [stored] = await rows('SELECT config_encrypted FROM payment_methods WHERE tenant_id = ? AND id = ?', [tenantAId, created.data.id]);
      expect(decryptSecretJson(String(stored!.config_encrypted), encryptionKey)).toEqual({
        ...merchant,
        sandbox: true,
        checkoutEnabled: false,
      });
      expect(JSON.stringify(created.data)).not.toContain(merchant.appSecret);
      const edit = await updatePaymentMethod(adminA, { db, client }, { id: created.data.id, label: 'Edited bKash' });
      expect(edit).toMatchObject({ ok: true, data: { hasBkashMerchant: true, bkashCheckoutEnabled: false } });
      const [after] = await rows('SELECT config_encrypted FROM payment_methods WHERE tenant_id = ? AND id = ?', [tenantAId, created.data.id]);
      expect(after!.config_encrypted).toBe(stored!.config_encrypted);
      const liveMerchant = { ...merchant, appKey: 'live-app-key', sandbox: false, webhookSecret: 'merchant-webhook-secret' };
      const replacement = await updatePaymentMethod(adminA, { db, client }, {
        id: created.data.id, label: 'Edited bKash', bkashMerchant: liveMerchant,
      });
      expect(replacement).toMatchObject({ ok: true, data: { hasBkashMerchant: true, bkashCheckoutEnabled: false } });
      const [replaced] = await rows('SELECT config_encrypted FROM payment_methods WHERE tenant_id = ? AND id = ?', [tenantAId, created.data.id]);
      expect(decryptSecretJson(String(replaced!.config_encrypted), encryptionKey)).toEqual({
        ...liveMerchant,
        checkoutEnabled: false,
      });

      // Toggle bkashCheckoutEnabled on/off without re-entering secrets, preserving credentials
      const enabledRes = await updatePaymentMethod(adminA, { db, client }, {
        id: created.data.id,
        label: 'Edited bKash',
        bkashCheckoutEnabled: true,
      });
      expect(enabledRes).toMatchObject({
        ok: true,
        data: { hasBkashMerchant: true, bkashCheckoutEnabled: true, bkashSandbox: false },
      });
      const [enabledRow] = await rows('SELECT config_encrypted FROM payment_methods WHERE tenant_id = ? AND id = ?', [tenantAId, created.data.id]);
      expect(decryptSecretJson(String(enabledRow!.config_encrypted), encryptionKey)).toEqual({
        ...liveMerchant,
        checkoutEnabled: true,
      });

      // Cannot enable checkout on a bKash method with no credentials
      const noCredsPm = await createPaymentMethod(adminA, { db, client }, {
        type: 'bkash',
        label: 'No Creds bKash',
      });
      expect(noCredsPm.ok).toBe(true);
      if (noCredsPm.ok) {
        expect(
          await updatePaymentMethod(adminA, { db, client }, {
            id: noCredsPm.data.id,
            label: 'No Creds bKash',
            bkashCheckoutEnabled: true,
          }),
        ).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
        await togglePaymentMethodActive(adminA, { db, client }, { id: noCredsPm.data.id, isActive: false });
      }
      expect(
        await createPaymentMethod(adminA, { db, client }, {
          type: 'bkash',
          label: 'Direct Enable Fail',
          bkashCheckoutEnabled: true,
        }),
      ).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
      expect(await updatePaymentMethod(adminB, { db, client }, {
        id: created.data.id, label: 'Other tenant', bkashMerchant: merchant,
      })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
      expect(await updatePaymentMethod(adminA, { db, client }, { id: cashAId, label: 'Cash', bkashMerchant: merchant })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
      const audits = await rows('SELECT before, after FROM audit_logs WHERE tenant_id = ? AND entity_id = ?', [tenantAId, created.data.id]);
      expect(JSON.stringify(audits)).not.toContain(merchant.password);
      expect(JSON.stringify(audits)).not.toContain(String(stored!.config_encrypted));
      await togglePaymentMethodActive(adminA, { db, client }, { id: created.data.id, isActive: false });
    } finally {
      if (previous === undefined) delete process.env.ENCRYPTION_KEY;
      else process.env.ENCRYPTION_KEY = previous;
    }
  });

  it('creates/updates/toggles payment methods, protects last active method, and never exposes configEncrypted', async () => {
    const pmRes = await createPaymentMethod(adminA, { db, client }, {
      type: 'bkash',
      label: 'bKash Merchant',
      accountNumber: '01711000111',
    });
    expect(pmRes.ok).toBe(true);
    if (!pmRes.ok) return;
    expect('configEncrypted' in pmRes.data).toBe(false);

    // Seed secret in DB directly to verify neither getMasterData nor updatePaymentMethod nor audit leaks it
    await exec('UPDATE payment_methods SET config_encrypted = ? WHERE id = ?', ['SUPER_SECRET_GCM_BLOB', pmRes.data.id]);

    const master = await getMasterData(adminA, { db, client });
    const dto = master.paymentMethods.find((p) => p.id === pmRes.data.id)!;
    expect('configEncrypted' in dto).toBe(false);

    const upd = await updatePaymentMethod(adminA, { db, client }, {
      id: pmRes.data.id,
      label: 'bKash Main',
      accountNumber: '01711000222',
    });
    expect(upd.ok).toBe(true);

    const [auditRow] = await rows(
      "SELECT before, after FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'payment_method.update'",
      [tenantAId, pmRes.data.id],
    );
    expect(String(auditRow!.before)).not.toContain('SUPER_SECRET_GCM_BLOB');
    expect(String(auditRow!.after)).not.toContain('SUPER_SECRET_GCM_BLOB');

    // Cannot deactivate last active method (cashAId is the other active one; deactivate pmRes first, then cash fails)
    expect((await togglePaymentMethodActive(adminA, { db, client }, { id: pmRes.data.id, isActive: false })).ok).toBe(true);
    expect(await togglePaymentMethodActive(adminA, { db, client }, { id: cashAId, isActive: false })).toEqual({
      ok: false,
      code: 'LAST_ACTIVE_PAYMENT_METHOD',
    });
  });

  it('enforces RBAC (inst_admin only), suspended tenant fail-closed, and tenant B isolation', async () => {
    await expect(getMasterData(cashierA, { db, client })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(getMasterData(collectorA, { db, client })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect(await createFund(cashierA, { db, client }, { code: 'C1', name: 'C1', isRestricted: false })).toEqual({
      ok: false,
      code: 'FORBIDDEN',
    });
    expect(await createHead(collectorA, { db, client }, { kind: 'income', code: 'H1', name: 'H1', scope: 'global', fundIds: [] })).toEqual({
      ok: false,
      code: 'FORBIDDEN',
    });

    // Suspended tenant can read (writable=false) but cannot write
    const suspData = await getMasterData(suspendedAdmin, { db, client });
    expect(suspData.writable).toBe(false);
    expect(await createFund(suspendedAdmin, { db, client }, { code: 'S1', name: 'S1', isRestricted: false })).toEqual({
      ok: false,
      code: 'TENANT_SUSPENDED',
    });

    // Tenant B cannot touch Tenant A rows
    expect(await updateFund(adminB, { db, client }, { id: mfAId, name: 'Hijack', isRestricted: false })).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    expect(await toggleFundActive(adminB, { db, client }, { id: mfAId, isActive: false })).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    expect(await updateHead(adminB, { db, client }, { id: donHeadAId, name: 'Hijack', scope: 'global', fundIds: [] })).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    expect(await updatePaymentMethod(adminB, { db, client }, { id: cashAId, label: 'Hijack' })).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    // Cross-tenant fundId in fund-scoped head fails cleanly
    expect(
      await createHead(adminB, { db, client }, { kind: 'income', code: 'X_TEN', name: 'Cross', scope: 'fund', fundIds: [gfAId] }),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });
  });
});

/**
 * Integration & security tests for P6-S03 Donor Portal:
 * - Donor ID + 6-digit PIN sign-in (ASCII + Bangla digits), tenant slug & alias resolution
 * - SHA-256 tokenHash in donor_sessions, audit_logs with actorDonorId, zero plain PIN leaks
 * - 5 failed attempts -> 15-min lockout + ONE donor.login.locked audit row + clearing on expiry / resetDonorPin
 * - IP rate limit (30 / 15 min)
 * - Cross-donor & cross-tenant isolation on pledges, 12-cell matrix, posted donations & receipts
 * - Strict cookie separation: staff session rejected on donor portal & donor cookie rejected on staff auth
 * - Sign-out invalidating donor session
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { ensureSystemGoodsUnits, resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { createAuth } from '@/server/auth/auth';
import { getUser, signUp } from '@/server/auth/service';
import { receiveGoods } from '@/server/ledger/goods';
import { createPledge, pausePledge, recordPledgePayment } from '@/server/ledger/pledge';
import { postEntry } from '@/server/ledger/post';
import { reverseEntry } from '@/server/ledger/reverse';
import { createDonor, resetDonorPin, toggleDonorActive } from './service';
import {
  DONOR_LOGIN_IP_LIMIT,
  DONOR_SESSION_COOKIE,
  donorSignIn,
  donorSignOut,
  getDonorPortalData,
  getDonorPortalSession,
  hashDonorSessionToken,
} from './portal';

const SECRET = 'test-secret-test-secret-test-secret-1234';
const NOW = new Date('2026-11-24T06:00:00Z'); // 2026-11-24 12:00 Asia/Dhaka

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let auth: ReturnType<typeof createAuth>;

let adminACtx: Ctx;
let adminBCtx: Ctx;
let tenantAId: string;
let tenantBId: string;
let suspendedTenantId: string;

let donorA1Id: string;
let donorA1Code: string;
let donorA1Pin: string;

let donorA2Id: string;
let donorA2Code: string;
let donorA2Pin: string;

let donorB1Id: string;
let donorB1Code: string;
let donorB1Pin: string;

let suspendedDonorCode: string;
let suspendedDonorPin: string;

let staffCookieHeader: string;
let staffSessionToken: string;

let seq = 0;
const key = (p = 'dp') => `${p}-${++seq}-${Math.random().toString(36).slice(2, 8)}`;
const ipHdr = (ip: string) => new Headers({ 'x-forwarded-for': ip, 'user-agent': 'Vitest/1.0' });
const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) =>
  (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

function toBanglaDigits(s: string): string {
  const bn = '০১২৩৪৫৬৭৮৯';
  return s.replace(/\d/g, (d) => bn[Number(d)]!);
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-donor-portal-'));
  client = createClient({ url: `file:${path.join(dir, 'dp.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  auth = createAuth({ db, secret: SECRET, baseURL: 'http://localhost:3000', nextCookies: false });

  // Create real Better Auth staff user for cookie separation verification
  const signUpRes = await signUp(
    { auth, db, headers: ipHdr('198.51.100.1') },
    { name: 'Staff Admin A', identifier: 'staff-a@example.com', password: 'correct horse battery' },
  );
  if (!signUpRes.ok) throw new Error('Failed to create staff user');
  staffCookieHeader = signUpRes.setCookies.map((c) => c.split(';')[0]).join('; ');
  const tokenPair = signUpRes.setCookies[0]!.split(';')[0]!;
  staffSessionToken = decodeURIComponent(tokenPair.slice(tokenPair.indexOf('=') + 1)).split('.')[0]!;

  const ts = NOW.getTime();
  const uAdmB: CtxUser = {
    id: 'u-dp-admB',
    name: 'Admin B',
    mobile: null,
    email: 'dp-admB@x.com',
    locale: 'bn',
  };
  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
    [uAdmB.id, uAdmB.name, uAdmB.email, ts, ts],
  );

  tenantAId = 'ten-dp-A';
  tenantBId = 'ten-dp-B';
  suspendedTenantId = 'ten-dp-S';

  await exec(
    'INSERT INTO tenants (id,slug,name,name_bn,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?)',
    [
      tenantAId, 'noor-madrasa', 'Noor Madrasa', 'নূর মাদরাসা', '+8801700000101', 'Mirpur, Dhaka', 'active', signUpRes.user.id, ts, ts,
      tenantBId, 'barakah-mosque', 'Barakah Mosque', 'বারাকাহ মসজিদ', '+8801700000102', 'Sylhet', 'active', uAdmB.id, ts, ts,
      suspendedTenantId, 'closed-org', 'Closed Org', null, '+8801700000103', 'Dhaka', 'suspended', signUpRes.user.id, ts, ts,
    ],
  );

  // Add slug alias for Tenant A
  await exec('INSERT INTO tenant_slug_aliases (slug, tenant_id) VALUES (?, ?)', [
    'old-noor-slug',
    tenantAId,
  ]);

  await seedTenant(db, tenantAId);
  await seedTenant(db, tenantBId);
  await seedTenant(db, suspendedTenantId);
  await ensureSystemGoodsUnits(db);

  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      'm-dp-admA', tenantAId, signUpRes.user.id, 'inst_admin', 'active', ts, ts,
      'm-dp-admB', tenantBId, uAdmB.id, 'inst_admin', 'active', ts, ts,
      'm-dp-admS', suspendedTenantId, signUpRes.user.id, 'inst_admin', 'active', ts, ts,
    ],
  );

  adminACtx = (await resolveCtx(db, signUpRes.user, 'noor-madrasa'))!;
  adminBCtx = (await resolveCtx(db, uAdmB, 'barakah-mosque'))!;

  // Donors in Tenant A (A1 and A2) and Tenant B (B1)
  const dA1 = await createDonor(adminACtx, { db, client }, {
    name: 'Haji Karim',
    nameBn: 'হাজী করিম',
    mobile: '01711111111',
    issuePin: true,
  });
  if (!dA1.ok) throw new Error('dA1 failed');
  donorA1Id = dA1.data.donor.id;
  donorA1Code = dA1.data.donor.donorCode;
  donorA1Pin = dA1.data.initialPin!;

  const dA2 = await createDonor(adminACtx, { db, client }, {
    name: 'Selim Mia',
    nameBn: 'সেলিম মিয়া',
    mobile: '01722222222',
    issuePin: true,
  });
  if (!dA2.ok) throw new Error('dA2 failed');
  donorA2Id = dA2.data.donor.id;
  donorA2Code = dA2.data.donor.donorCode;
  donorA2Pin = dA2.data.initialPin!;

  const dB1 = await createDonor(adminBCtx, { db, client }, {
    name: 'Tariq Hasan',
    nameBn: 'তারেক হাসান',
    mobile: '01833333333',
    issuePin: true,
  });
  if (!dB1.ok) throw new Error('dB1 failed');
  donorB1Id = dB1.data.donor.id;
  donorB1Code = dB1.data.donor.donorCode;
  donorB1Pin = dB1.data.initialPin!;

  // Suspended tenant donor
  await exec(
    'INSERT INTO donors (id,tenant_id,donor_code,name,pin_hash,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?,?)',
    ['don-susp-1', suspendedTenantId, 'D-0001', 'Susp Donor', (await rows('SELECT pin_hash FROM donors WHERE id = ?', [donorA1Id]))[0]!.pin_hash, signUpRes.user.id, ts, ts],
  );
  suspendedDonorCode = 'D-0001';
  suspendedDonorPin = donorA1Pin;

  // Lookup funds, heads, payment methods, units for Tenant A and Tenant B
  const [fundA] = await rows("SELECT id FROM funds WHERE tenant_id = ? AND code = 'GF'", [tenantAId]);
  const [headA] = await rows("SELECT id FROM heads WHERE tenant_id = ? AND kind = 'income' AND is_system = 0 LIMIT 1", [tenantAId]);
  const [pmA] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantAId]);
  const [unitKg] = await rows("SELECT id FROM goods_units WHERE code = 'kg' AND tenant_id IS NULL LIMIT 1");

  const [fundB] = await rows("SELECT id FROM funds WHERE tenant_id = ? AND code = 'GF'", [tenantBId]);
  const [headB] = await rows("SELECT id FROM heads WHERE tenant_id = ? AND kind = 'income' AND is_system = 0 LIMIT 1", [tenantBId]);
  const [pmB] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantBId]);

  const gfA = String(fundA!.id);
  const incHeadA = String(headA!.id);
  const cashA = String(pmA!.id);

  // Create Pledge 1 for Donor A1 (monthly ৳500 starting 2026-09) and pay ৳750 (Sep paid, Oct partial)
  const pA1 = await createPledge(adminACtx, { db, client }, {
    donorId: donorA1Id,
    fundId: gfA,
    headId: incHeadA,
    frequency: 'monthly',
    amount: 500_00,
    startPeriod: '2026-09',
  }, { now: NOW });
  if (!pA1.ok) throw new Error('pA1 failed');

  const payA1 = await recordPledgePayment(adminACtx, { db, client }, {
    pledgeId: pA1.data.pledge.id,
    paymentMethodId: cashA,
    amount: 750_00,
    entryDate: '2026-11-20',
    idempotencyKey: key('pay-a1'),
  }, { now: NOW });
  if (!payA1.ok) throw new Error(`payA1 failed: ${payA1.code}`);

  // Create Pledge 2 for Donor A1 (paused after creation)
  const pA1Paused = await createPledge(adminACtx, { db, client }, {
    donorId: donorA1Id,
    fundId: gfA,
    headId: incHeadA,
    frequency: 'monthly',
    amount: 200_00,
    startPeriod: '2026-10',
  }, { now: NOW });
  if (!pA1Paused.ok) throw new Error('pA1Paused failed');
  await pausePledge(adminACtx, { db, client }, { pledgeId: pA1Paused.data.pledge.id }, { now: NOW });

  // Direct income + reversal (voided) for Donor A1
  const voidTarget = await postEntry(adminACtx, { db, client }, {
    type: 'income',
    entryDate: '2026-11-24',
    fundId: gfA,
    headId: incHeadA,
    paymentMethodId: cashA,
    amount: 100_00,
    donorId: donorA1Id,
    memo: 'INTERNAL_STAFF_MEMO_SECRET',
    idempotencyKey: key('inc-void'),
  }, { now: NOW });
  if (!voidTarget.ok) throw new Error(`voidTarget failed: ${voidTarget.code}`);
  await reverseEntry(adminACtx, { db, client }, {
    entryId: voidTarget.data.entry.id,
    reason: 'Wrong entry amount',
    idempotencyKey: key('rev-a1'),
  }, { now: NOW });

  // Goods receipt donation for Donor A1
  const goodsA1 = await receiveGoods(adminACtx, { db, client }, {
    entryDate: '2026-11-22',
    fundId: gfA,
    headId: incHeadA,
    donorId: donorA1Id,
    description: 'Basmati Rice',
    unitId: String(unitKg!.id),
    quantityMilli: 25_000,
    estimatedValue: 2500_00,
    idempotencyKey: key('goods-a1'),
  }, { now: NOW });
  if (!goodsA1.ok) throw new Error(`goodsA1 failed: ${goodsA1.code}`);

  // Donor A2 donation & pledge (same tenant, different donor - must NEVER leak to A1)
  const pA2 = await createPledge(adminACtx, { db, client }, {
    donorId: donorA2Id,
    fundId: gfA,
    headId: incHeadA,
    frequency: 'monthly',
    amount: 999_00,
    startPeriod: '2026-10',
  }, { now: NOW });
  if (!pA2.ok) throw new Error('pA2 failed');
  await postEntry(adminACtx, { db, client }, {
    type: 'income',
    entryDate: '2026-11-21',
    fundId: gfA,
    headId: incHeadA,
    paymentMethodId: cashA,
    amount: 3333_00,
    donorId: donorA2Id,
    idempotencyKey: key('inc-a2'),
  }, { now: NOW });

  // Donor B1 donation & pledge (different tenant - must NEVER leak to A1)
  const gfB = String(fundB!.id);
  const incHeadB = String(headB!.id);
  const cashB = String(pmB!.id);
  const pB1 = await createPledge(adminBCtx, { db, client }, {
    donorId: donorB1Id,
    fundId: gfB,
    headId: incHeadB,
    frequency: 'monthly',
    amount: 777_00,
    startPeriod: '2026-10',
  }, { now: NOW });
  if (!pB1.ok) throw new Error('pB1 failed');
  await postEntry(adminBCtx, { db, client }, {
    type: 'income',
    entryDate: '2026-11-21',
    fundId: gfB,
    headId: incHeadB,
    paymentMethodId: cashB,
    amount: 4444_00,
    donorId: donorB1Id,
    idempotencyKey: key('inc-b1'),
  }, { now: NOW });
}, 60_000);

afterAll(async () => {
  client.close();
  await new Promise((r) => setTimeout(r, 200));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe('Donor Portal Auth, Lockout, Rate Limiting & Cookie Separation', () => {
  it('signs in with Donor ID + PIN (including Bangla digits & slug alias), hashes token, audits with actorDonorId, and signs out', async () => {
    const res = await donorSignIn(
      {
        db,
        client,
        secret: SECRET,
        headers: ipHdr('203.0.113.10'),
        now: () => NOW,
      },
      {
        slug: 'old-noor-slug', // resolves via tenant_slug_aliases -> noor-madrasa
        donorCode: donorA1Code.toLowerCase(),
        pin: toBanglaDigits(donorA1Pin),
      },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.token.length).toBeGreaterThanOrEqual(32);
    expect(res.session.donor.id).toBe(donorA1Id);
    expect(res.session.donor.tenantId).toBe(tenantAId);
    expect(res.session.tenant.slug).toBe('noor-madrasa');

    // donor_sessions stores SHA-256 hex digest, never the plain token
    const sessRows = await rows('SELECT token_hash FROM donor_sessions WHERE donor_id = ?', [donorA1Id]);
    expect(sessRows).toHaveLength(1);
    expect(String(sessRows[0]!.token_hash)).toBe(hashDonorSessionToken(res.token));
    expect(String(sessRows[0]!.token_hash)).not.toBe(res.token);

    // Audit row written with actorDonorId and NEVER contains plain PIN or token
    const auditRows = await rows(
      "SELECT action, actor_donor_id, after FROM audit_logs WHERE tenant_id = ? AND action = 'donor.login.success' AND entity_id = ?",
      [tenantAId, donorA1Id],
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]!.actor_donor_id).toBe(donorA1Id);
    expect(String(auditRows[0]!.after)).not.toContain(donorA1Pin);
    expect(String(auditRows[0]!.after)).not.toContain(res.token);

    // Session fixation: signing in again replaces the old session token
    const res2 = await donorSignIn(
      {
        db,
        client,
        secret: SECRET,
        headers: ipHdr('203.0.113.10'),
        now: () => NOW,
        replaceToken: res.token,
      },
      {
        slug: 'noor-madrasa',
        donorCode: donorA1Code,
        pin: donorA1Pin,
      },
    );
    expect(res2.ok).toBe(true);
    if (!res2.ok) return;
    expect(await getDonorPortalSession({ db }, res.token, NOW)).toBeNull();
    expect(await getDonorPortalSession({ db }, res2.token, NOW)).not.toBeNull();

    // Sign out deletes donor_sessions row and invalidates getDonorPortalSession
    await donorSignOut({ client }, res2.token);
    expect(await getDonorPortalSession({ db }, res2.token, NOW)).toBeNull();
  });

  it('enforces strict cookie separation between staff sessions and donor sessions', async () => {
    const res = await donorSignIn(
      {
        db,
        client,
        secret: SECRET,
        headers: ipHdr('203.0.113.11'),
        now: () => NOW,
      },
      { slug: 'noor-madrasa', donorCode: donorA1Code, pin: donorA1Pin },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // 1. Donor cookie MUST be rejected by staff auth (currentUser / getUser)
    const staffCheckWithDonorCookie = await getUser({
      auth,
      db,
      headers: new Headers({ cookie: `${DONOR_SESSION_COOKIE}=${res.token}` }),
    });
    expect(staffCheckWithDonorCookie).toBeNull();

    // 2. Staff session token MUST be rejected by donor portal session lookup
    expect(await getDonorPortalSession({ db }, staffSessionToken, NOW)).toBeNull();
    expect(
      await getDonorPortalSession({ db }, staffCookieHeader, NOW),
    ).toBeNull();

    // Verify real staff cookie still works for staff auth
    const staffCheckReal = await getUser({
      auth,
      db,
      headers: new Headers({ cookie: staffCookieHeader }),
    });
    expect(staffCheckReal?.email).toBe('staff-a@example.com');

    await donorSignOut({ client }, res.token);
  });

  it('locks donor after 5 failed attempts for 15 min with ONE lockout audit row, and clears lockout on expiry or resetDonorPin', async () => {
    const wrongPin = donorA2Pin === '000000' ? '111111' : '000000';
    let clock = NOW;

    // 4 failed attempts -> INVALID_CREDENTIALS
    for (let i = 1; i <= 4; i++) {
      const r = await donorSignIn(
        { db, client, secret: SECRET, headers: ipHdr('203.0.113.20'), now: () => clock },
        { slug: 'noor-madrasa', donorCode: donorA2Code, pin: wrongPin },
      );
      expect(r).toEqual({ ok: false, code: 'INVALID_CREDENTIALS' });
    }

    // 5th failed attempt -> locks for 15 min & writes ONE donor.login.locked audit row
    const r5 = await donorSignIn(
      { db, client, secret: SECRET, headers: ipHdr('203.0.113.20'), now: () => clock },
      { slug: 'noor-madrasa', donorCode: donorA2Code, pin: wrongPin },
    );
    expect(r5).toEqual({ ok: false, code: 'LOCKED', retryAfterSec: 15 * 60 });

    // 6th attempt (even with CORRECT PIN!) while locked -> still LOCKED and NO second lockout audit row
    const r6 = await donorSignIn(
      { db, client, secret: SECRET, headers: ipHdr('203.0.113.20'), now: () => clock },
      { slug: 'noor-madrasa', donorCode: donorA2Code, pin: donorA2Pin },
    );
    expect(r6.ok).toBe(false);
    if (!r6.ok) expect(r6.code).toBe('LOCKED');

    const lockAudits = await rows(
      "SELECT action, after FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'donor.login.locked'",
      [tenantAId, donorA2Id],
    );
    expect(lockAudits).toHaveLength(1);
    expect(String(lockAudits[0]!.after)).not.toContain(wrongPin);

    // Advance 16 minutes -> lockout expired -> correct PIN succeeds & resets counters
    clock = new Date(NOW.getTime() + 16 * 60 * 1000);
    const rAfterExpiry = await donorSignIn(
      { db, client, secret: SECRET, headers: ipHdr('203.0.113.21'), now: () => clock },
      { slug: 'noor-madrasa', donorCode: donorA2Code, pin: donorA2Pin },
    );
    expect(rAfterExpiry.ok).toBe(true);
    if (rAfterExpiry.ok) await donorSignOut({ client }, rAfterExpiry.token);

    const [afterExpRow] = await rows(
      'SELECT pin_failed_attempts, pin_locked_until FROM donors WHERE id = ?',
      [donorA2Id],
    );
    expect(afterExpRow!.pin_failed_attempts).toBe(0);
    expect(afterExpRow!.pin_locked_until).toBeNull();

    // Lock again (5 wrong attempts), then clear lockout immediately via staff resetDonorPin
    for (let i = 1; i <= 5; i++) {
      await donorSignIn(
        { db, client, secret: SECRET, headers: ipHdr('203.0.113.22'), now: () => clock },
        { slug: 'noor-madrasa', donorCode: donorA2Code, pin: wrongPin },
      );
    }
    const resetRes = await resetDonorPin(adminACtx, { db, client }, { id: donorA2Id });
    expect(resetRes.ok).toBe(true);
    if (!resetRes.ok) return;
    donorA2Pin = resetRes.data.pin;

    const rAfterReset = await donorSignIn(
      { db, client, secret: SECRET, headers: ipHdr('203.0.113.22'), now: () => clock },
      { slug: 'noor-madrasa', donorCode: donorA2Code, pin: donorA2Pin },
    );
    expect(rAfterReset.ok).toBe(true);
    if (rAfterReset.ok) await donorSignOut({ client }, rAfterReset.token);
  });

  it('enforces IP rate limit (30 / 15 min) and rejects suspended tenants & deactivated donors', async () => {
    const spamIp = '203.0.113.99';
    expect(DONOR_LOGIN_IP_LIMIT).toEqual({ max: 30, windowSec: 15 * 60 });

    for (let i = 1; i <= 30; i++) {
      const r = await donorSignIn(
        { db, client, secret: SECRET, headers: ipHdr(spamIp), now: () => NOW },
        { slug: 'unknown-slug', donorCode: 'D-9999', pin: '000000' },
      );
      expect(r).toEqual({ ok: false, code: 'INVALID_CREDENTIALS' });
    }

    const blocked = await donorSignIn(
      { db, client, secret: SECRET, headers: ipHdr(spamIp), now: () => NOW },
      { slug: 'noor-madrasa', donorCode: donorA1Code, pin: donorA1Pin },
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.code).toBe('RATE_LIMITED');
    }

    // Suspended tenant cannot sign in
    const susp = await donorSignIn(
      { db, client, secret: SECRET, headers: ipHdr('203.0.113.100'), now: () => NOW },
      { slug: 'closed-org', donorCode: suspendedDonorCode, pin: suspendedDonorPin },
    );
    expect(susp).toEqual({ ok: false, code: 'INVALID_CREDENTIALS' });

    // Active donor logs in, then staff deactivates them -> session is immediately rejected
    const bLogin = await donorSignIn(
      { db, client, secret: SECRET, headers: ipHdr('203.0.113.101'), now: () => NOW },
      { slug: 'barakah-mosque', donorCode: donorB1Code, pin: donorB1Pin },
    );
    expect(bLogin.ok).toBe(true);
    if (!bLogin.ok) return;

    await toggleDonorActive(adminBCtx, { db, client }, { id: donorB1Id, isActive: false });
    expect(await getDonorPortalSession({ db }, bLogin.token, NOW)).toBeNull();
    await toggleDonorActive(adminBCtx, { db, client }, { id: donorB1Id, isActive: true });
    await donorSignOut({ client }, bLogin.token);
  });
});

describe('Donor Portal Data, Pledge Matrix & Cross-Donor / Cross-Tenant Isolation', () => {
  it('loads strictly scoped pledges (12-cell Intl matrix), donation history, and receipts without leaking other donors or tenants', async () => {
    const signInRes = await donorSignIn(
      { db, client, secret: SECRET, headers: ipHdr('203.0.113.50'), now: () => NOW },
      { slug: 'noor-madrasa', donorCode: donorA1Code, pin: donorA1Pin },
    );
    expect(signInRes.ok).toBe(true);
    if (!signInRes.ok) return;

    const session = await getDonorPortalSession({ db }, signInRes.token, NOW);
    expect(session).not.toBeNull();
    if (!session) return;

    const dataBn = await getDonorPortalData({ db }, session, { year: 2026, locale: 'bn' }, NOW);
    expect(dataBn.institution.name).toBe('Noor Madrasa');
    expect(dataBn.institution.nameBn).toBe('নূর মাদরাসা');
    expect(dataBn.donor.donorCode).toBe(donorA1Code);

    // Pledges: only Donor A1's 2 pledges (active + paused), never A2 or B1
    expect(dataBn.pledges).toHaveLength(2);
    const activePledge = dataBn.pledges.find((p) => p.status === 'active')!;
    const pausedPledge = dataBn.pledges.find((p) => p.status === 'paused')!;
    expect(activePledge).toBeDefined();
    expect(pausedPledge).toBeDefined();
    expect(dataBn.pledges.every((p) => p.amount !== 999_00 && p.amount !== 777_00)).toBe(true);

    // 12-cell matrix for 2026 with Intl.DateTimeFormat month labels
    expect(activePledge.cells).toHaveLength(12);
    expect(activePledge.cells[0]!.period).toBe('2026-01');
    expect(activePledge.cells[0]!.status).toBe('not_yet'); // before startPeriod 2026-09
    expect(activePledge.cells[8]!.period).toBe('2026-09');
    expect(activePledge.cells[8]!.status).toBe('paid');
    expect(activePledge.cells[9]!.period).toBe('2026-10');
    expect(activePledge.cells[9]!.status).toBe('partial');
    expect(activePledge.cells[9]!.paidAmount).toBe(250_00);
    expect(activePledge.cells[9]!.dueAmount).toBe(500_00);
    expect(activePledge.cells[10]!.period).toBe('2026-11');
    expect(activePledge.cells[10]!.status).toBe('unpaid');
    expect(activePledge.cells[11]!.period).toBe('2026-12');
    expect(activePledge.cells[11]!.status).toBe('not_yet');
    // Paused pledge keeps past unpaid (2026-10) and waives current/future periods (2026-11, 2026-12)
    expect(pausedPledge.cells[9]!.status).toBe('unpaid');
    expect(pausedPledge.cells[10]!.status).toBe('waived');
    expect(pausedPledge.cells[11]!.status).toBe('waived');

    // Donations: 3 entries for A1 (pledge payment 750, goods receipt 2500, voided income 100); never A2 (3333) or B1 (4444)
    expect(dataBn.donations).toHaveLength(3);
    expect(dataBn.donations.some((d) => d.amount === 3333_00 || d.amount === 4444_00)).toBe(false);
    expect(JSON.stringify(dataBn)).not.toContain('INTERNAL_STAFF_MEMO_SECRET');

    const goodsItem = dataBn.donations.find((d) => d.type === 'goods_receipt')!;
    expect(goodsItem.amount).toBe(2500_00);
    expect(goodsItem.goods?.description).toBe('Basmati Rice');
    expect(goodsItem.goods?.quantityMilli).toBe(25_000);
    expect(goodsItem.receiptNo).toMatch(/^AQ-2026-/);
    expect(goodsItem.shareToken).toBeTruthy();

    const voidedItem = dataBn.donations.find((d) => d.isVoided)!;
    expect(voidedItem.amount).toBe(100_00);

    // Non-voided total = 750_00 + 2500_00 = 3250_00
    expect(dataBn.summary.totalDonatedPoisha).toBe(3250_00);
    expect(dataBn.summary.donationCount).toBe(2);
    expect(dataBn.summary.activePledgeCount).toBe(1);
    expect(dataBn.summary.arrearsCount).toBe(3); // active: 2026-10 partial (250) + 2026-11 unpaid (500); paused: 2026-10 unpaid (200)
    expect(dataBn.summary.arrearsAmount).toBe(950_00);

    // English locale month labels differ from Bangla and also come from Intl
    const dataEn = await getDonorPortalData({ db }, session, { year: 2026, locale: 'en' }, NOW);
    expect(dataEn.monthLabels[0]!.shortLabel).toBe('Jan');
    expect(dataEn.monthLabels[0]!.shortLabel).not.toBe(dataBn.monthLabels[0]!.shortLabel);

    await donorSignOut({ client }, signInRes.token);
  });
});

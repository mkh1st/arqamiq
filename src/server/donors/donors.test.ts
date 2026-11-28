/**
 * Integration & unit tests for P6-S01 Donors, quick-add & Donor ID + PIN:
 * - scrypt PIN helper (random 6-digit, random 16-byte salt, constant-time verify)
 * - Gapless per-tenant donorCode (D-0001, D-0002) + custom override + duplicate checks
 * - BD mobile normalization & duplicate detection across formats (017 / +88017 / Bangla digits)
 * - Search by name, nameBn, mobile, donorCode; soft deactivate/activate; PIN reset clears lockout
 * - Security: PIN and pinHash NEVER stored in audit_logs or returned in DonorDto
 * - RBAC: collector can list/quickadd but gets FORBIDDEN on edit/deactivate/pin-reset; cashier & admin allowed
 * - Suspended tenant & read-only fail-closed; strict tenant A/B isolation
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
import { generateDonorPin, hashDonorPin, verifyDonorPin } from './pin';
import { createDonor, listDonors, resetDonorPin, toggleDonorActive, updateDonor } from './service';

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

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) =>
  (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-donors-'));
  client = createClient({ url: `file:${path.join(dir, 'd.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });

  const ts = Date.now();
  const uAdmA: CtxUser = { id: 'u-d-admA', name: 'Admin A', mobile: null, email: 'd-admA@x.com', locale: 'bn' };
  const uCashA: CtxUser = { id: 'u-d-cashA', name: 'Cashier A', mobile: null, email: 'd-cashA@x.com', locale: 'bn' };
  const uColA: CtxUser = { id: 'u-d-colA', name: 'Collector A', mobile: null, email: 'd-colA@x.com', locale: 'bn' };
  const uAdmB: CtxUser = { id: 'u-d-admB', name: 'Admin B', mobile: null, email: 'd-admB@x.com', locale: 'bn' };

  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?),(?,?,?,0,1,?,?),(?,?,?,0,1,?,?),(?,?,?,0,1,?,?)',
    [
      uAdmA.id, uAdmA.name, uAdmA.email, ts, ts,
      uCashA.id, uCashA.name, uCashA.email, ts, ts,
      uColA.id, uColA.name, uColA.email, ts, ts,
      uAdmB.id, uAdmB.name, uAdmB.email, ts, ts,
    ],
  );

  tenantAId = 'ten-don-A';
  tenantBId = 'ten-don-B';
  const suspId = 'ten-don-S';

  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?)',
    [
      tenantAId, 'don-a', 'Don A', '+8801700000011', 'Dhaka', 'active', uAdmA.id, ts, ts,
      tenantBId, 'don-b', 'Don B', '+8801700000012', 'Dhaka', 'active', uAdmB.id, ts, ts,
      suspId, 'don-s', 'Don S', '+8801700000013', 'Dhaka', 'suspended', uAdmA.id, ts, ts,
    ],
  );

  await seedTenant(db, tenantAId);
  await seedTenant(db, tenantBId);
  await seedTenant(db, suspId);

  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      'm-d-admA', tenantAId, uAdmA.id, 'inst_admin', 'active', ts, ts,
      'm-d-cashA', tenantAId, uCashA.id, 'cashier', 'active', ts, ts,
      'm-d-colA', tenantAId, uColA.id, 'collector', 'active', ts, ts,
      'm-d-admB', tenantBId, uAdmB.id, 'inst_admin', 'active', ts, ts,
      'm-d-admS', suspId, uAdmA.id, 'inst_admin', 'active', ts, ts,
    ],
  );

  adminA = (await resolveCtx(db, uAdmA, 'don-a'))!;
  cashierA = (await resolveCtx(db, uCashA, 'don-a'))!;
  collectorA = (await resolveCtx(db, uColA, 'don-a'))!;
  adminB = (await resolveCtx(db, uAdmB, 'don-b'))!;
  suspendedAdmin = (await resolveCtx(db, uAdmA, 'don-s'))!;
});

afterAll(async () => {
  client.close();
  await new Promise((r) => setTimeout(r, 150));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe('Donor PIN scrypt crypto helper', () => {
  it('generates 6-digit PINs, hashes with random 16-byte salt, and verifies with timingSafeEqual', () => {
    const pin = generateDonorPin();
    expect(pin).toMatch(/^\d{6}$/);

    const h1 = hashDonorPin(pin);
    const h2 = hashDonorPin(pin);
    expect(h1).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(h2).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(h1).not.toBe(h2); // distinct salts

    expect(verifyDonorPin(pin, h1)).toBe(true);
    expect(verifyDonorPin(pin, h2)).toBe(true);
    expect(verifyDonorPin(pin === '000000' ? '000001' : '000000', h1)).toBe(false);
    expect(verifyDonorPin('12345', h1)).toBe(false);
    expect(verifyDonorPin(pin, 'bad-format')).toBe(false);
    expect(verifyDonorPin(pin, 'scrypt$abcd$ef01')).toBe(false);

    expect(() => hashDonorPin('1234')).toThrow();
    expect(() => hashDonorPin('abcdef')).toThrow();
  });
});

describe('Donor CRUD, search, PIN reset, RBAC, and tenant isolation', () => {
  let donor1Id: string;
  let donor2Id: string;

  it('creates donors with gapless per-tenant donorCode, normalized BD mobile, optional initial PIN, and safe DTO + audit', async () => {
    const r1 = await createDonor(adminA, { db, client }, {
      name: 'Haji Abdul Karim',
      nameBn: 'হাজী আব্দুল করিম',
      mobile: '০১৭১২৩৪৫৬৭৮',
      email: 'KARIM@Example.com',
      address: 'Mirpur, Dhaka',
      issuePin: true,
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;

    donor1Id = r1.data.donor.id;
    expect(r1.data.donor.donorCode).toBe('D-0001');
    expect(r1.data.donor.mobile).toBe('+8801712345678');
    expect(r1.data.donor.email).toBe('karim@example.com');
    expect(r1.data.donor.hasPin).toBe(true);
    expect(r1.data.initialPin).toMatch(/^\d{6}$/);
    expect('pinHash' in r1.data.donor).toBe(false);

    // Verify stored pin_hash matches initialPin
    const [dbRow] = await rows('SELECT pin_hash FROM donors WHERE id = ?', [donor1Id]);
    expect(verifyDonorPin(r1.data.initialPin!, String(dbRow!.pin_hash))).toBe(true);

    // Audit log must NEVER contain initialPin or pinHash
    const audits = await rows('SELECT action, after FROM audit_logs WHERE entity_id = ?', [donor1Id]);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.action).toBe('donor.create');
    expect(String(audits[0]!.after)).not.toContain(r1.data.initialPin!);
    expect(String(audits[0]!.after)).not.toContain(String(dbRow!.pin_hash));

    // Duplicate mobile across format variants is rejected
    const dupMob = await createDonor(collectorA, { db, client }, {
      name: 'Duplicate Mobile',
      mobile: '+8801712345678',
    });
    expect(dupMob).toEqual({ ok: false, code: 'DUPLICATE_MOBILE', fieldErrors: { mobile: ['duplicate'] } });

    // Collector CANNOT issue a PIN during quick-add
    const colPinAttempt = await createDonor(collectorA, { db, client }, {
      name: 'Collector Pin Bypass Attempt',
      mobile: '01811223345',
      issuePin: true,
    });
    expect(colPinAttempt).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Collector CAN quick-add a second donor without PIN -> gets D-0002
    const r2 = await createDonor(collectorA, { db, client }, {
      name: 'Rahim Uddin',
      nameBn: 'রহিম উদ্দিন',
      mobile: '01811223344',
      issuePin: false,
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    donor2Id = r2.data.donor.id;
    expect(r2.data.donor.donorCode).toBe('D-0002');
    expect(r2.data.donor.hasPin).toBe(false);
    expect(r2.data.initialPin).toBeNull();
  });

  it('supports donorCode override and rejects duplicate donorCode in same tenant', async () => {
    const custom = await createDonor(cashierA, { db, client }, {
      name: 'Custom Code Donor',
      donorCode: 'vip-99',
    });
    expect(custom.ok).toBe(true);
    if (!custom.ok) return;
    expect(custom.data.donor.donorCode).toBe('VIP-99');

    const dup = await createDonor(cashierA, { db, client }, {
      name: 'Another',
      donorCode: 'VIP-99',
    });
    expect(dup).toEqual({ ok: false, code: 'DUPLICATE_CODE', fieldErrors: { donorCode: ['duplicate'] } });
  });

  it('searches by name, nameBn, mobile (ASCII & Bangla digits), and donorCode', async () => {
    const byBn = await listDonors(collectorA, { db, client }, { query: 'করিম' });
    expect(byBn.ok).toBe(true);
    if (byBn.ok) expect(byBn.data.map((d) => d.id)).toEqual([donor1Id]);

    const byCode = await listDonors(collectorA, { db, client }, { query: 'D-0002' });
    expect(byCode.ok).toBe(true);
    if (byCode.ok) expect(byCode.data.map((d) => d.id)).toEqual([donor2Id]);

    const byBanglaMobile = await listDonors(collectorA, { db, client }, { query: '০১৮১১' });
    expect(byBanglaMobile.ok).toBe(true);
    if (byBanglaMobile.ok) expect(byBanglaMobile.data.map((d) => d.id)).toEqual([donor2Id]);
  });

  it('allows cashier/admin to edit and soft-deactivate/reactivate donors, while collector gets FORBIDDEN', async () => {
    const colEdit = await updateDonor(collectorA, { db, client }, { id: donor2Id, name: 'Blocked Edit' });
    expect(colEdit).toEqual({ ok: false, code: 'FORBIDDEN' });

    const colToggle = await toggleDonorActive(collectorA, { db, client }, { id: donor2Id, isActive: false });
    expect(colToggle).toEqual({ ok: false, code: 'FORBIDDEN' });

    const cashEdit = await updateDonor(cashierA, { db, client }, {
      id: donor2Id,
      name: 'Rahim Uddin Updated',
      nameBn: 'রহিম উদ্দিন',
      mobile: '01811223344',
      address: 'Uttara, Dhaka',
    });
    expect(cashEdit.ok).toBe(true);
    if (cashEdit.ok) {
      expect(cashEdit.data.name).toBe('Rahim Uddin Updated');
      expect(cashEdit.data.address).toBe('Uttara, Dhaka');
    }

    const deact = await toggleDonorActive(cashierA, { db, client }, { id: donor2Id, isActive: false });
    expect(deact.ok).toBe(true);
    if (deact.ok) expect(deact.data.isActive).toBe(false);

    // Hidden from default active list, visible with includeInactive: true
    const activeOnly = await listDonors(collectorA, { db, client }, {});
    if (activeOnly.ok) expect(activeOnly.data.some((d) => d.id === donor2Id)).toBe(false);

    const withInactive = await listDonors(cashierA, { db, client }, { includeInactive: true });
    if (withInactive.ok) expect(withInactive.data.some((d) => d.id === donor2Id)).toBe(true);

    const react = await toggleDonorActive(adminA, { db, client }, { id: donor2Id, isActive: true });
    expect(react.ok).toBe(true);
    if (react.ok) expect(react.data.isActive).toBe(true);
  });

  it('resets Donor PIN (scrypt + clears lockout + never logs plain PIN), collector gets FORBIDDEN', async () => {
    const colReset = await resetDonorPin(collectorA, { db, client }, { id: donor1Id });
    expect(colReset).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Simulate lockout
    await exec('UPDATE donors SET pin_failed_attempts = 5, pin_locked_until = ? WHERE id = ?', [
      Date.now() + 600_000,
      donor1Id,
    ]);

    const res = await resetDonorPin(cashierA, { db, client }, { id: donor1Id });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.data.donorId).toBe(donor1Id);
    expect(res.data.donorCode).toBe('D-0001');
    expect(res.data.pin).toMatch(/^\d{6}$/);

    const [row] = await rows('SELECT pin_hash, pin_failed_attempts, pin_locked_until FROM donors WHERE id = ?', [donor1Id]);
    expect(Number(row!.pin_failed_attempts)).toBe(0);
    expect(row!.pin_locked_until).toBeNull();
    expect(verifyDonorPin(res.data.pin, String(row!.pin_hash))).toBe(true);

    const audits = await rows(
      "SELECT action, after FROM audit_logs WHERE entity_id = ? AND action = 'donor.pin.reset'",
      [donor1Id],
    );
    expect(audits).toHaveLength(1);
    expect(JSON.parse(String(audits[0]!.after))).toEqual({ pinReset: true });
    expect(String(audits[0]!.after)).not.toContain(res.data.pin);
  });

  it('enforces tenant B isolation and suspended/read-only fail-closed', async () => {
    // Tenant B gets its own gapless D-0001 without colliding with Tenant A
    const b1 = await createDonor(adminB, { db, client }, { name: 'Tenant B Donor' });
    expect(b1.ok).toBe(true);
    if (b1.ok) expect(b1.data.donor.donorCode).toBe('D-0001');

    // Tenant B cannot see or mutate Tenant A's donors
    const bList = await listDonors(adminB, { db, client }, { includeInactive: true });
    if (bList.ok) expect(bList.data.every((d) => d.id !== donor1Id)).toBe(true);

    expect(await updateDonor(adminB, { db, client }, { id: donor1Id, name: 'Hacked' })).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    expect(await toggleDonorActive(adminB, { db, client }, { id: donor1Id, isActive: false })).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    expect(await resetDonorPin(adminB, { db, client }, { id: donor1Id })).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });

    // Suspended tenant fails closed on all writes
    expect(await createDonor(suspendedAdmin, { db, client }, { name: 'Blocked' })).toEqual({
      ok: false,
      code: 'TENANT_SUSPENDED',
    });
    const readOnlyCtx = Object.freeze({ ...adminA, writable: false });
    expect(await resetDonorPin(readOnlyCtx, { db, client }, { id: donor1Id })).toEqual({
      ok: false,
      code: 'READ_ONLY',
    });
  });
});

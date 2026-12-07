/**
 * Integration tests for P5-S02 (users, roles, collector scopes, CR05 reset, CR06 temp-password + invite consent,
 * ADMIN_CHANGE_BLOCKED + cancelPendingTransfer, last-admin guard, rate limit, RBAC & tenancy).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { createTenantDb, resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { seedTenant } from '@/db/seed';
import { createAuth } from '@/server/auth/auth';
import { changePassword, getUser, signIn, signUp, type AuthDeps } from '@/server/auth/service';
import { listPendingInvitations, respondToInvitation } from '@/server/auth/staff';
import { cancelPendingTransfer } from '@/server/ledger/transfers';
import { getEntryFormOptions } from '@/server/reports/entry-options';
import {
  addOrInviteMember,
  changeMemberRole,
  getUsersSettingsData,
  resetMemberPassword,
  setMemberActive,
  updateMemberHeadScopes,
} from './users';

const SECRET = 'test-secret-test-secret-test-secret-1234';
let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let auth: ReturnType<typeof createAuth>;

let adminA: Ctx;
let cashierA: Ctx;
let adminB: Ctx;
let suspendedAdmin: Ctx;

let tenantAId: string;
let tenantBId: string;
let mfAId: string;
let gfAId: string;
let donHeadAId: string;
let officeHeadAId: string;
let salaryHeadAId: string;
let goodsGainAId: string;
let donHeadBId: string;

let n = 0;
const nextMobile = () => `017${String(20_000_000 + ++n * 137).slice(-8)}`;
const hdr = (ip = `10.5.${Math.floor(++n / 250)}.${n % 250}`) => new Headers({ 'x-forwarded-for': ip });
const authDeps = (headers = hdr()): AuthDeps & { client: Client } => ({ auth, db, client, headers });
const withCookies = (setCookies: string[]) => {
  const h = hdr();
  h.set('cookie', setCookies.map((c) => c.split(';')[0]).join('; '));
  return h;
};

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-users-'));
  client = createClient({ url: `file:${path.join(dir, 'u.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  auth = createAuth({ db, secret: SECRET, baseURL: 'http://localhost:3000', nextCookies: false });

  const ts = Date.now();
  const uAdmA: CtxUser = { id: 'u-usr-admA', name: 'Admin A', mobile: '+8801700000101', email: null, locale: 'bn' };
  const uCashA: CtxUser = { id: 'u-usr-cashA', name: 'Cashier A', mobile: '+8801700000102', email: null, locale: 'bn' };
  const uAdmB: CtxUser = { id: 'u-usr-admB', name: 'Admin B', mobile: '+8801700000103', email: null, locale: 'bn' };

  await exec(
    'INSERT INTO users (id,name,email,mobile,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,?,0,1,?,?),(?,?,?,?,0,1,?,?),(?,?,?,?,0,1,?,?)',
    [
      uAdmA.id, uAdmA.name, `${uAdmA.mobile}@phone.arqamiq.app`, uAdmA.mobile, ts, ts,
      uCashA.id, uCashA.name, `${uCashA.mobile}@phone.arqamiq.app`, uCashA.mobile, ts, ts,
      uAdmB.id, uAdmB.name, `${uAdmB.mobile}@phone.arqamiq.app`, uAdmB.mobile, ts, ts,
    ],
  );

  tenantAId = 'ten-usr-A';
  tenantBId = 'ten-usr-B';
  const suspId = 'ten-usr-S';
  await exec(
    'INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?)',
    [
      tenantAId, 'usr-a', 'Users A', '+8801700000101', 'Dhaka', 'active', uAdmA.id, ts, ts,
      tenantBId, 'usr-b', 'Users B', '+8801700000103', 'Dhaka', 'active', uAdmB.id, ts, ts,
      suspId, 'usr-s', 'Users S', '+8801700000101', 'Dhaka', 'suspended', uAdmA.id, ts, ts,
    ],
  );

  await seedTenant(db, tenantAId);
  await seedTenant(db, tenantBId);
  await seedTenant(db, suspId);

  await exec(
    'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)',
    [
      'm-usr-admA', tenantAId, uAdmA.id, 'inst_admin', 'active', ts, ts,
      'm-usr-cashA', tenantAId, uCashA.id, 'cashier', 'active', ts, ts,
      'm-usr-admB', tenantBId, uAdmB.id, 'inst_admin', 'active', ts, ts,
      'm-usr-admS', suspId, uAdmA.id, 'inst_admin', 'active', ts, ts,
    ],
  );

  const fsA = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantAId]);
  gfAId = String(fsA.find((f) => f.code === 'GF')!.id);
  mfAId = String(fsA.find((f) => f.code === 'MF')!.id);
  const hsA = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantAId]);
  donHeadAId = String(hsA.find((h) => h.code === 'DONATION')!.id);
  officeHeadAId = String(hsA.find((h) => h.code === 'OFFICE_INCOME')!.id);
  salaryHeadAId = String(hsA.find((h) => h.code === 'SALARY')!.id);
  goodsGainAId = String(hsA.find((h) => h.code === 'GOODS_GAIN')!.id);
  const hsB = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantBId]);
  donHeadBId = String(hsB.find((h) => h.code === 'DONATION')!.id);

  adminA = (await resolveCtx(db, uAdmA, 'usr-a'))!;
  cashierA = (await resolveCtx(db, uCashA, 'usr-a'))!;
  adminB = (await resolveCtx(db, uAdmB, 'usr-b'))!;
  suspendedAdmin = (await resolveCtx(db, uAdmA, 'usr-s'))!;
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

describe('P5-S02 CR06: new account temp password, claim attack block, forced change & CR05 reset', () => {
  it('limits temporary credential issuance to regular staff sessions', async () => {
    const impersonating: Ctx = { ...adminA, impersonation: { id: 'access', mode: 'write', originalSessionId: 'operator' } };
    const result = await addOrInviteMember(impersonating, { auth, db, client, secret: SECRET }, {
      name: 'New staff', mobile: nextMobile(), role: 'cashier', headIds: [],
    });
    expect(result).toEqual({ ok: false, code: 'FORBIDDEN' });
  });

  it('creates new user with one-time temp password (never audited in clear), blocks signup claim attack, and forces password change', async () => {
    const mobile = nextMobile();
    const res = await addOrInviteMember(
      adminA,
      { auth, db, client, secret: SECRET },
      { mobile, name: 'New Collector', role: 'collector', headIds: [donHeadAId] },
    );
    expect(res.ok).toBe(true);
    if (!res.ok || res.data.mode !== 'created') throw new Error('expected created');

    const { member, tempPassword } = res.data;
    expect(tempPassword).toMatch(/^\d{6}$/);
    expect(member.headIds).toEqual([donHeadAId]);

    // Temp password never stored in audit_logs
    const [auditRow] = await rows(
      "SELECT after FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'member.create_temp_password'",
      [tenantAId, member.membershipId],
    );
    expect(String(auditRow!.after)).not.toContain(tempPassword);
    expect(JSON.parse(String(auditRow!.after))).toMatchObject({ tempPasswordIssued: true });

    // Auto-donor created for newly created staff user (never copies synthetic phone email)
    const staffDonors = await rows('SELECT donor_code, name, mobile, email, is_active FROM donors WHERE tenant_id = ? AND mobile = ?', [tenantAId, member.mobile]);
    expect(staffDonors).toEqual([{ donor_code: 'D-0001', name: 'New Collector', mobile: member.mobile, email: null, is_active: 1 }]);

    // Claim-by-signup attack on the same mobile fails with ACCOUNT_EXISTS
    const claimAttempt = await signUp(authDeps(), { name: 'Attacker', identifier: mobile, password: 'attacker-password-123' });
    expect(claimAttempt).toMatchObject({ ok: false, code: 'ACCOUNT_EXISTS' });

    // New collector signs in with tempPassword -> mustChangePassword is true
    const loginRes = await signIn(authDeps(), { identifier: mobile, password: tempPassword });
    expect(loginRes.ok).toBe(true);
    if (!loginRes.ok) return;
    expect(loginRes.user.mustChangePassword).toBe(true);

    // Second active session (to verify changePassword revokes other sessions)
    const secondLogin = await signIn(authDeps(), { identifier: mobile, password: tempPassword });
    expect(secondLogin.ok).toBe(true);
    if (!secondLogin.ok) return;

    // Wrong current password rejected
    const badChange = await changePassword(authDeps(withCookies(loginRes.setCookies)), member.userId, {
      currentPassword: 'wrong-password',
      newPassword: 'fresh-password-123',
    });
    expect(badChange).toEqual({ ok: false, code: 'INVALID_CREDENTIALS' });

    // Valid password change clears mustChangePassword & revokes second session
    const goodChange = await changePassword(authDeps(withCookies(loginRes.setCookies)), member.userId, {
      currentPassword: tempPassword,
      newPassword: 'fresh-password-123',
    });
    expect(goodChange).toEqual({ ok: true });

    const meAfter = await getUser(authDeps(withCookies(loginRes.setCookies)));
    expect(meAfter?.mustChangePassword).toBe(false);
    expect(await getUser(authDeps(withCookies(secondLogin.setCookies)))).toBeNull();

    // Old temp password no longer works
    const oldPwLogin = await signIn(authDeps(), { identifier: mobile, password: tempPassword });
    expect(oldPwLogin).toMatchObject({ ok: false, code: 'INVALID_CREDENTIALS' });

    // Admin resets member's password (CR05) -> issues new temp password, revokes existing sessions, sets mustChangePassword=true
    const resetRes = await resetMemberPassword(adminA, { auth, db, client }, { membershipId: member.membershipId });
    expect(resetRes.ok).toBe(true);
    if (!resetRes.ok) return;
    expect(resetRes.data.tempPassword).not.toBe(tempPassword);
    expect(await getUser(authDeps(withCookies(loginRes.setCookies)))).toBeNull();

    const resetSignIn = await signIn(authDeps(), { identifier: mobile, password: resetRes.data.tempPassword });
    expect(resetSignIn.ok).toBe(true);
    if (resetSignIn.ok) expect(resetSignIn.user.mustChangePassword).toBe(true);

    // Self-reset blocked
    expect(await resetMemberPassword(adminA, { auth, db, client }, { membershipId: 'm-usr-admA' })).toEqual({
      ok: false,
      code: 'SELF_RESET_FORBIDDEN',
    });

    // Audit never contains reset temp password
    const [resetAudit] = await rows(
      "SELECT after FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'member.password.reset'",
      [tenantAId, member.membershipId],
    );
    expect(String(resetAudit!.after)).not.toContain(resetRes.data.tempPassword);
  });
});

describe('P5-S02 CR06: inviting existing user & explicit accept/decline consent', () => {
  it('invites existing user without silently activating them; user declines then gets re-invited and accepts', async () => {
    const mobile = nextMobile();
    const su = await signUp(authDeps(), { name: 'Existing Staff', identifier: mobile, password: 'password-1234' });
    expect(su.ok).toBe(true);
    if (!su.ok) return;

    const inv1 = await addOrInviteMember(
      adminA,
      { auth, db, client, secret: SECRET },
      { mobile, role: 'cashier' },
    );
    expect(inv1.ok).toBe(true);
    if (!inv1.ok || inv1.data.mode !== 'invited') throw new Error('expected invited');
    const membershipId = inv1.data.member.membershipId;
    expect(inv1.data.member.status).toBe('invited');

    // Duplicate invite blocked
    expect(
      await addOrInviteMember(adminA, { auth, db, client, secret: SECRET }, { mobile, role: 'cashier' }),
    ).toEqual({ ok: false, code: 'ALREADY_INVITED' });

    // Admin cannot force-activate an unaccepted invite
    expect(await setMemberActive(adminA, { db, client }, { membershipId, active: true })).toEqual({
      ok: false,
      code: 'INVITE_PENDING',
    });

    // Resolve context is null until accepted
    expect(await resolveCtx(db, su.user, 'usr-a')).toBeNull();

    // Pending invitation visible to the user
    const pending = await listPendingInvitations(db, su.user.id);
    expect(pending.some((p) => p.membershipId === membershipId)).toBe(true);

    // Another user cannot respond to someone else's invitation
    expect(await respondToInvitation({ db, client }, adminA.user.id, membershipId, 'accept')).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });

    // User declines -> status disabled
    expect(await respondToInvitation({ db, client }, su.user.id, membershipId, 'decline')).toMatchObject({
      ok: true,
      decision: 'decline',
    });
    expect(await resolveCtx(db, su.user, 'usr-a')).toBeNull();

    // Admin re-invites as collector -> user accepts -> active!
    const inv2 = await addOrInviteMember(
      adminA,
      { auth, db, client, secret: SECRET },
      { mobile, role: 'collector', headIds: [donHeadAId] },
    );
    expect(inv2.ok).toBe(true);
    expect(await respondToInvitation({ db, client }, su.user.id, membershipId, 'accept')).toMatchObject({
      ok: true,
      decision: 'accept',
    });

    // Accepting invitation auto-creates donor record (with real email null for mobile-only user), and re-enabling does not duplicate
    const normalizedMobile = su.user.mobile;
    const invitedDonors = await rows('SELECT id, name, mobile, email FROM donors WHERE tenant_id = ? AND mobile = ?', [tenantAId, normalizedMobile]);
    expect(invitedDonors).toHaveLength(1);
    expect(invitedDonors[0]).toMatchObject({ name: 'Existing Staff', mobile: normalizedMobile, email: null });

    await setMemberActive(adminA, { db, client }, { membershipId, active: false });
    await setMemberActive(adminA, { db, client }, { membershipId, active: true });
    expect(await rows('SELECT id FROM donors WHERE tenant_id = ? AND mobile = ?', [tenantAId, normalizedMobile])).toHaveLength(1);

    const ctxAfter = await resolveCtx(db, su.user, 'usr-a');
    expect(ctxAfter?.role).toBe('collector');

    // Already active -> re-inviting returns ALREADY_MEMBER
    expect(
      await addOrInviteMember(adminA, { auth, db, client, secret: SECRET }, { mobile, role: 'cashier' }),
    ).toEqual({ ok: false, code: 'ALREADY_MEMBER' });
  });
});

describe('P5-S02: last-admin guard, ADMIN_CHANGE_BLOCKED + cancelPendingTransfer, collector scopes & RBAC', () => {
  it('blocks demoting/disabling the last active admin (LAST_ACTIVE_ADMIN) and enforces ADMIN_CHANGE_BLOCKED until pending transfer is cancelled', async () => {
    // Only 1 active admin in tenantA right now -> cannot demote or disable self
    expect(await changeMemberRole(adminA, { db, client }, { membershipId: 'm-usr-admA', role: 'cashier' })).toEqual({
      ok: false,
      code: 'LAST_ACTIVE_ADMIN',
    });
    expect(await setMemberActive(adminA, { db, client }, { membershipId: 'm-usr-admA', active: false })).toEqual({
      ok: false,
      code: 'LAST_ACTIVE_ADMIN',
    });

    // Promote cashierA to inst_admin (now 2 active admins)
    const prom = await changeMemberRole(adminA, { db, client }, { membershipId: 'm-usr-cashA', role: 'inst_admin' });
    expect(prom.ok).toBe(true);

    // Seed a pending_approval transfer out of restricted fund MF
    const lAdm = createTenantDb(adminA, { db, client }, { ledgerWriter: true });
    const laMf = await lAdm.write((w) =>
      w.ensureLedgerAccount({ fundId: mfAId, type: 'asset_cash', headId: null, paymentMethodId: null, key: `${mfAId}:asset_cash:-`, name: 'MF Cash' }),
    );
    const laGf = await lAdm.write((w) =>
      w.ensureLedgerAccount({ fundId: gfAId, type: 'asset_cash', headId: null, paymentMethodId: null, key: `${gfAId}:asset_cash:-`, name: 'GF Cash' }),
    );
    const iftId = 'ift-usr-block-1';
    await exec(
      "INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,tamleek_note,status,requested_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,'pending_approval',?,?)",
      [iftId, tenantAId, mfAId, gfAId, laMf.id, laGf.id, 10_000, 'Need funds', 'Tamleek completed with eligible poor', adminA.user.id, Date.now()],
    );

    const dataBlocked = await getUsersSettingsData(adminA, { db, client });
    expect(dataBlocked.pendingRestrictedTransfers.map((t) => t.id)).toContain(iftId);

    // Demoting or disabling the second admin hits DB trigger LEDGER:ADMIN_CHANGE_BLOCKED
    expect(await changeMemberRole(adminA, { db, client }, { membershipId: 'm-usr-cashA', role: 'cashier' })).toEqual({
      ok: false,
      code: 'ADMIN_CHANGE_BLOCKED',
    });
    expect(await setMemberActive(adminA, { db, client }, { membershipId: 'm-usr-cashA', active: false })).toEqual({
      ok: false,
      code: 'ADMIN_CHANGE_BLOCKED',
    });

    // Cancel pending transfer -> unblocks demotion!
    const cancelled = await cancelPendingTransfer(adminA, { db, client }, iftId, 'Cancelled to adjust admin roles');
    expect(cancelled).toEqual({ ok: true, data: { transferId: iftId, status: 'cancelled' } });

    const demoted = await changeMemberRole(adminA, { db, client }, { membershipId: 'm-usr-cashA', role: 'cashier' });
    expect(demoted.ok).toBe(true);
    if (demoted.ok) expect(demoted.data.role).toBe('cashier');
  });

  it('updates collector head scopes (audited, rejects system/expense/cross-tenant heads) and updates entry form options', async () => {
    const mobile = nextMobile();
    const created = await addOrInviteMember(
      adminA,
      { auth, db, client, secret: SECRET },
      { mobile, name: 'Scoped Collector', role: 'collector', headIds: [donHeadAId] },
    );
    expect(created.ok).toBe(true);
    if (!created.ok || created.data.mode !== 'created') throw new Error('expected created');

    const colMembershipId = created.data.member.membershipId;
    const colCtx = (await resolveCtx(db, {
      id: created.data.member.userId,
      name: 'Scoped Collector',
      mobile,
      email: null,
      locale: 'bn',
    }, 'usr-a'))!;

    // Rejects expense head, system head, and tenant B head
    expect(
      await updateMemberHeadScopes(adminA, { db, client }, { membershipId: colMembershipId, headIds: [salaryHeadAId] }),
    ).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(
      await updateMemberHeadScopes(adminA, { db, client }, { membershipId: colMembershipId, headIds: [goodsGainAId] }),
    ).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(
      await updateMemberHeadScopes(adminA, { db, client }, { membershipId: colMembershipId, headIds: [donHeadBId] }),
    ).toEqual({ ok: false, code: 'NOT_FOUND' });

    // Switch scope to OFFICE_INCOME
    const upd = await updateMemberHeadScopes(adminA, { db, client }, { membershipId: colMembershipId, headIds: [officeHeadAId] });
    expect(upd.ok).toBe(true);
    if (upd.ok) expect(upd.data.headIds).toEqual([officeHeadAId]);

    const opts = await getEntryFormOptions(colCtx, { db, client }, 'bn');
    expect(opts.heads.map((h) => h.id)).toEqual([officeHeadAId]);
  });

  it('enforces RBAC, suspended tenant fail-closed, cross-tenant isolation, and invite rate limiting', async () => {
    await expect(getUsersSettingsData(cashierA, { db, client })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(
      await addOrInviteMember(cashierA, { auth, db, client, secret: SECRET }, { mobile: nextMobile(), name: 'X', role: 'collector' }),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });

    // Suspended tenant can read, cannot write
    const suspRead = await getUsersSettingsData(suspendedAdmin, { db, client });
    expect(suspRead.writable).toBe(false);
    expect(
      await addOrInviteMember(suspendedAdmin, { auth, db, client, secret: SECRET }, { mobile: nextMobile(), name: 'X', role: 'collector' }),
    ).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });

    // Tenant B cannot alter Tenant A memberships
    expect(await changeMemberRole(adminB, { db, client }, { membershipId: 'm-usr-cashA', role: 'collector' })).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    expect(await resetMemberPassword(adminB, { auth, db, client }, { membershipId: 'm-usr-cashA' })).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });

    // Rate limit on tenantB invites (20/hour -> 21st returns RATE_LIMITED)
    for (let i = 0; i < 20; i++) {
      // use invalid/new or fast-path — rate limit increments before user creation
      const r = await addOrInviteMember(
        adminB,
        { auth, db, client, secret: SECRET },
        { mobile: nextMobile(), role: 'cashier' }, // missing name returns NAME_REQUIRED after hitting limit
      );
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('NAME_REQUIRED');
    }
    const limited = await addOrInviteMember(
      adminB,
      { auth, db, client, secret: SECRET },
      { mobile: nextMobile(), name: 'Over Limit', role: 'cashier' },
    );
    expect(limited).toEqual({ ok: false, code: 'RATE_LIMITED' });
  });
});

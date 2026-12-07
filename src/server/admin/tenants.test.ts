import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/libsql';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { migrateDb } from '@/db/migrate';
import * as schema from '@/db/schema';
import { createAuth } from '@/server/auth/auth';
import { AuthzError } from '@/server/auth/rbac';
import { signIn } from '@/server/auth/service';
import { platformSettingsSchema, resetInstAdminPasswordSchema } from './schemas';
import {
  listAdminTenantAdmins,
  listAdminTenants,
  loadAdminHealth,
  loadAdminPlatformSettings,
  resetAdminTenantAdminPassword,
  saveAdminPlatformSettings,
  setAdminTenantStatus,
} from './tenants';

const dir = mkdtempSync(path.join(tmpdir(), 'aq-console-'));
const client = createClient({ url: pathToFileURL(path.join(dir, 'test.db')).href });
const db = drizzle(client, { schema });
const auth = createAuth({ db, secret: 'test-secret-test-secret-test-secret-1234', baseURL: 'http://localhost:3000' });
const { authorize } = vi.hoisted(() => ({ authorize: vi.fn() }));
vi.mock('./auth', () => ({ requireSuperAdmin: authorize }));
vi.mock('@/server/auth/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/auth')>()),
  getAuth: () => ({ auth, client, db }),
}));

beforeAll(async () => {
  await migrateDb(client);
  const authCtx = await auth.$context;
  const saPassHash = await authCtx.password.hash('super-secret-pass');
  const staffPassHash = await authCtx.password.hash('old-staff-pass');
  await db.insert(schema.users).values([
    { id: 'platform', name: 'Platform', email: 'platform@example.test', isSuperAdmin: true },
    { id: 'staff', name: 'Staff', email: 'staff@example.test', mobile: '+8801711111111' },
    { id: 'cashier_u', name: 'Cashier', email: 'cashier@example.test' },
  ]);
  await db.insert(schema.authAccounts).values([
    { id: 'acc_platform', accountId: 'platform', providerId: 'credential', userId: 'platform', password: saPassHash },
    { id: 'acc_staff', accountId: 'staff', providerId: 'credential', userId: 'staff', password: staffPassHash },
  ]);
  await db.insert(schema.sessions).values([
    { id: 'platform-session', userId: 'platform', token: 'active-test-session', expiresAt: new Date(Date.now() + 3_600_000) },
    { id: 'expired-session', userId: 'platform', token: 'expired-test-session', expiresAt: new Date(0) },
    { id: 'staff-old-session', userId: 'staff', token: 'staff-old-session-tok', expiresAt: new Date(Date.now() + 3_600_000) },
  ]);
  await db.insert(schema.tenants).values([
    { id: 'alpha', slug: 'alpha', name: 'Alpha', mobile: '01', address: 'Dhaka', createdBy: 'staff' },
    { id: 'beta', slug: 'beta', name: 'Beta', mobile: '02', address: 'Dhaka', createdBy: 'staff' },
  ]);
  await db.insert(schema.memberships).values([
    { id: 'm_staff_alpha', tenantId: 'alpha', userId: 'staff', role: 'inst_admin', status: 'active' },
    { id: 'm_cash_alpha', tenantId: 'alpha', userId: 'cashier_u', role: 'cashier', status: 'active' },
  ]);
  await db.insert(schema.integrityAlerts).values([
    { id: 'latest', tenantId: 'beta', check: 'balance_drift', details: { diff: 25 } },
    { id: 'old', tenantId: 'alpha', check: 'receipt_gap', details: {}, resolvedAt: new Date() },
  ]);
});

afterAll(async () => {
  client.close();
  await delay(150);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    // libSQL's SQLite transaction connections can keep the file open until the test worker exits on Windows.
    if ((error as NodeJS.ErrnoException).code !== 'EBUSY') throw error;
  }
});

it('requires platform authority for every read and write', async () => {
  authorize.mockRejectedValue(new AuthzError('FORBIDDEN'));
  await expect(listAdminTenants()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(loadAdminHealth()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(setAdminTenantStatus('alpha', 'active', 'suspended')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(await db.select().from(schema.auditLogs)).toEqual([]);
});

it('audits the cross-tenant list and the financial alert read', async () => {
  authorize.mockResolvedValue({ id: 'platform', sessionId: 'platform-session' });
  expect(await listAdminTenants()).toMatchObject([{ slug: 'alpha' }, { slug: 'beta' }]);
  expect(await loadAdminHealth()).toMatchObject([{ id: 'latest', tenantId: 'beta', details: { diff: 25 } }]);
  const audit = await db.select().from(schema.auditLogs);
  expect(audit).toEqual(expect.arrayContaining([
    expect.objectContaining({ actorUserId: 'platform', tenantId: null, action: 'admin.tenants.read' }),
    expect.objectContaining({ actorUserId: 'platform', tenantId: 'beta', action: 'admin.health.read', entityId: 'latest' }),
  ]));
});

it('changes the selected tenant only, rejects a stale form and audits both transitions', async () => {
  authorize.mockResolvedValue({ id: 'platform', sessionId: 'platform-session' });
  expect(await setAdminTenantStatus('alpha', 'active', 'suspended')).toBe(true);
  expect(await setAdminTenantStatus('alpha', 'active', 'suspended')).toBe(false);
  expect(await listAdminTenants()).toMatchObject([{ status: 'suspended' }, { status: 'active' }]);
  expect(await setAdminTenantStatus('alpha', 'suspended', 'active')).toBe(true);
  const audit = (await db.select().from(schema.auditLogs)).filter((r) => r.entityType === 'tenant');
  expect(audit).toMatchObject([
    { tenantId: 'alpha', action: 'admin.tenant.suspend', before: { status: 'active' }, after: { status: 'suspended' } },
    { tenantId: 'alpha', action: 'admin.tenant.unsuspend', before: { status: 'suspended' }, after: { status: 'active' } },
  ]);
});

it('requires a live platform session at the time of a tenant status change', async () => {
  authorize.mockResolvedValue({ id: 'platform', sessionId: 'expired-session' });
  await expect(setAdminTenantStatus('alpha', 'active', 'suspended')).rejects.toMatchObject({ code: 'FORBIDDEN' });
});

it('fails closed when an audit row cannot be written', async () => {
  authorize.mockResolvedValue({ id: 'missing-actor' });
  await expect(loadAdminHealth()).rejects.toThrow();
  await expect(setAdminTenantStatus('alpha', 'active', 'suspended')).rejects.toThrow();
  expect(await db.select({ status: schema.tenants.status }).from(schema.tenants)).toEqual([
    { status: 'active' }, { status: 'active' },
  ]);
});

it('lists active inst_admin targets and performs audited sole-admin password recovery (CR05)', async () => {
  authorize.mockResolvedValue({ id: 'platform', sessionId: 'platform-session' });

  const admins = await listAdminTenantAdmins();
  expect(admins).toEqual([{ tenantId: 'alpha', userId: 'staff', name: 'Staff', mobile: '+8801711111111' }]);

  // Schema rejects ZWSP/whitespace-padded reasons
  expect(resetInstAdminPasswordSchema.safeParse({
    tenantId: 'alpha',
    targetUserId: 'staff',
    reason: '\u200B\n\t   \u00A0   \n',
    password: 'super-secret-pass',
  }).success).toBe(false);

  // Wrong Super Admin password fails without changing target sessions
  const wrongPw = await resetAdminTenantAdminPassword({
    tenantId: 'alpha',
    targetUserId: 'staff',
    reason: 'Verified owner phone call ticket #101',
    password: 'wrong-password',
  });
  expect(wrongPw).toEqual({ ok: false, code: 'INVALID_PASSWORD' });
  expect(await db.select().from(schema.sessions).where(eq(schema.sessions.userId, 'staff'))).toHaveLength(1);

  // Non-inst_admin (cashier) cannot be targeted via admin recovery
  const nonAdmin = await resetAdminTenantAdminPassword({
    tenantId: 'alpha',
    targetUserId: 'cashier_u',
    reason: 'Verified owner phone call ticket #102',
    password: 'super-secret-pass',
  });
  expect(nonAdmin).toEqual({ ok: false, code: 'NOT_FOUND' });

  // Valid Super Admin reset revokes sessions, sets mustChangePassword, audits without secrets, and issues temp password
  const res = await resetAdminTenantAdminPassword({
    tenantId: 'alpha',
    targetUserId: 'staff',
    reason: 'Verified owner phone call ticket #103',
    password: 'super-secret-pass',
  });
  expect(res.ok).toBe(true);
  if (!res.ok) return;
  expect(res.tempPassword).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

  const [staffUser] = await db.select().from(schema.users).where(eq(schema.users.id, 'staff'));
  expect(staffUser?.mustChangePassword).toBe(true);
  expect(await db.select().from(schema.sessions).where(eq(schema.sessions.userId, 'staff'))).toHaveLength(0);

  const audits = await db
    .select()
    .from(schema.auditLogs)
    .where(eq(schema.auditLogs.action, 'admin.inst_admin_password_reset'));
  expect(audits).toHaveLength(1);
  expect(audits[0]).toMatchObject({
    tenantId: 'alpha',
    actorUserId: 'platform',
    effectiveUserId: 'staff',
    entityId: 'm_staff_alpha',
  });
  expect(JSON.stringify(audits[0])).not.toContain(res.tempPassword);
  expect(JSON.stringify(audits[0])).not.toContain('super-secret-pass');

  // Target admin can sign in with the issued temp password and is flagged mustChangePassword
  const login = await signIn(
    { auth, db, headers: new Headers({ 'x-forwarded-for': '10.9.9.9' }) },
    { identifier: 'staff@example.test', password: res.tempPassword },
  );
  expect(login.ok).toBe(true);
  if (login.ok) expect(login.user.mustChangePassword).toBe(true);

  // Rate limit blocks after 5 failed Super Admin password attempts
  for (let i = 0; i < 5; i++) {
    const attempt = await resetAdminTenantAdminPassword({
      tenantId: 'alpha',
      targetUserId: 'staff',
      reason: 'Verified owner phone call ticket #104',
      password: 'bad-password',
    });
    expect(attempt).toEqual({ ok: false, code: 'INVALID_PASSWORD' });
  }
  const limited = await resetAdminTenantAdminPassword({
    tenantId: 'alpha',
    targetUserId: 'staff',
    reason: 'Verified owner phone call ticket #105',
    password: 'super-secret-pass',
  });
  expect(limited).toEqual({ ok: false, code: 'RATE_LIMITED' });
});

it('loads and updates platform invite/APK settings with audit and HTTPS validation', async () => {
  authorize.mockRejectedValue(new AuthzError('FORBIDDEN'));
  await expect(loadAdminPlatformSettings()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(
    saveAdminPlatformSettings({
      apkDownloadUrl: 'https://drive.google.com/file/d/abc/view',
      inviteMessageBn: 'স্বাগতম {name} {apk}',
      inviteMessageEn: 'Welcome {name} {apk}',
    }),
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });

  expect(
    platformSettingsSchema.safeParse({
      apkDownloadUrl: 'http://drive.google.com/file/d/abc/view',
      inviteMessageBn: '',
      inviteMessageEn: '',
    }).success,
  ).toBe(false);
  expect(
    platformSettingsSchema.safeParse({
      apkDownloadUrl: 'javascript:alert(1)',
      inviteMessageBn: '',
      inviteMessageEn: '',
    }).success,
  ).toBe(false);

  authorize.mockResolvedValue({ id: 'platform', sessionId: 'platform-session' });
  expect(await loadAdminPlatformSettings()).toEqual({
    apkDownloadUrl: null,
    inviteMessageBn: null,
    inviteMessageEn: null,
  });

  const saved = await saveAdminPlatformSettings({
    apkDownloadUrl: 'https://drive.google.com/file/d/abc/view',
    inviteMessageBn: 'স্বাগতম {name} {login} {credential} {apk}',
    inviteMessageEn: 'Welcome {name} {login} {credential} {apk}',
  });
  expect(saved).toEqual({
    apkDownloadUrl: 'https://drive.google.com/file/d/abc/view',
    inviteMessageBn: 'স্বাগতম {name} {login} {credential} {apk}',
    inviteMessageEn: 'Welcome {name} {login} {credential} {apk}',
  });
  expect(await loadAdminPlatformSettings()).toEqual(saved);

  const cleared = await saveAdminPlatformSettings({
    apkDownloadUrl: null,
    inviteMessageBn: null,
    inviteMessageEn: null,
  });
  expect(cleared).toEqual({
    apkDownloadUrl: null,
    inviteMessageBn: null,
    inviteMessageEn: null,
  });

  const audits = await db
    .select()
    .from(schema.auditLogs)
    .where(eq(schema.auditLogs.action, 'admin.platform_settings.update'));
  expect(audits).toHaveLength(2);
  expect(audits[0]).toMatchObject({
    tenantId: null,
    actorUserId: 'platform',
    entityType: 'platform_settings',
    entityId: 'default',
    before: { apkDownloadUrl: null, inviteMessageBn: null, inviteMessageEn: null },
    after: {
      apkDownloadUrl: 'https://drive.google.com/file/d/abc/view',
      inviteMessageBn: 'স্বাগতম {name} {login} {credential} {apk}',
      inviteMessageEn: 'Welcome {name} {login} {credential} {apk}',
    },
  });
});

it('seeds mkamrulh1st@gmail.com as a Super Admin via one-time migration and supports signIn', async () => {
  const [seeded] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, 'mkamrulh1st@gmail.com'));
  expect(seeded).toMatchObject({
    email: 'mkamrulh1st@gmail.com',
    isSuperAdmin: true,
    isActive: true,
    mustChangePassword: true,
  });

  const login = await signIn(
    { auth, db, headers: new Headers({ 'x-forwarded-for': '10.9.9.10' }) },
    { identifier: 'mkamrulh1st@gmail.com', password: 'password' },
  );
  expect(login.ok).toBe(true);
  if (login.ok) {
    expect(login.user.mustChangePassword).toBe(true);
  }
});

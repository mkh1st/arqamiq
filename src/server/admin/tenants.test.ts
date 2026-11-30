import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { migrateDb } from '@/db/migrate';
import * as schema from '@/db/schema';
import { AuthzError } from '@/server/auth/rbac';
import { listAdminTenants, loadAdminHealth, setAdminTenantStatus } from './tenants';

const dir = mkdtempSync(path.join(tmpdir(), 'aq-console-'));
const client = createClient({ url: pathToFileURL(path.join(dir, 'test.db')).href });
const db = drizzle(client, { schema });
const { authorize } = vi.hoisted(() => ({ authorize: vi.fn() }));
vi.mock('./auth', () => ({ requireSuperAdmin: authorize }));
vi.mock('@/server/auth/auth', () => ({ getAuth: () => ({ client, db }) }));

beforeAll(async () => {
  await migrateDb(client);
  await db.insert(schema.users).values([
    { id: 'platform', name: 'Platform', email: 'platform@example.test', isSuperAdmin: true },
    { id: 'staff', name: 'Staff', email: 'staff@example.test' },
  ]);
  await db.insert(schema.sessions).values([
    { id: 'platform-session', userId: 'platform', token: 'active-test-session', expiresAt: new Date(Date.now() + 3_600_000) },
    { id: 'expired-session', userId: 'platform', token: 'expired-test-session', expiresAt: new Date(0) },
  ]);
  await db.insert(schema.tenants).values([
    { id: 'alpha', slug: 'alpha', name: 'Alpha', mobile: '01', address: 'Dhaka', createdBy: 'staff' },
    { id: 'beta', slug: 'beta', name: 'Beta', mobile: '02', address: 'Dhaka', createdBy: 'staff' },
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

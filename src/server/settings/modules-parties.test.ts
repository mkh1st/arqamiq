/**
 * Integration tests for P5-S05: tenant module toggles, parties CRUD + soft-deactivation,
 * BD mobile normalization, atomic audit rows, RBAC, suspended tenant, and cross-tenant isolation.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { createTenantDb, resolveCtx, tables, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { AuthzError } from '@/server/auth/rbac';
import { createInstitution } from '@/server/tenants/signup';
import {
  createParty,
  getModulesAndPartiesData,
  togglePartyActive,
  updateParty,
  updateTenantModules,
} from './modules-parties';

const SECRET = 'test-secret-test-secret-test-secret-1234';
let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let seq = 0;
const now = Date.now();

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });

async function mkUser(name: string): Promise<CtxUser> {
  const id = `u-mp-${++seq}`;
  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
    [id, name, `${id}@example.com`, now, now],
  );
  return { id, name, mobile: null, email: `${id}@example.com`, locale: 'bn' };
}

const formOf = (o: Record<string, string> = {}) => ({
  name: 'Al-Amanah Madrasah',
  nameBn: 'আল-আমানাহ মাদরাসা',
  mobile: '01712345678',
  email: '',
  address: 'Mirpur, Dhaka',
  idempotencyKey: `idem-mp-${++seq}-${Math.random().toString(36).slice(2, 10)}`,
  ...o,
});

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-mod-parties-'));
  client = createClient({ url: `file:${path.join(dir, 'mp.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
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

describe('P5-S05 module toggles & parties management', () => {
  let adminA: CtxUser;
  let cashierA: CtxUser;
  let adminB: CtxUser;
  let ctxA: Ctx;
  let ctxCashierA: Ctx;
  let ctxB: Ctx;

  beforeAll(async () => {
    adminA = await mkUser('Admin A');
    cashierA = await mkUser('Cashier A');
    adminB = await mkUser('Admin B');

    await createInstitution({ db, client, secret: SECRET }, adminA, formOf({ slug: 'mp-tenant-a' }), 'bn');
    await createInstitution({ db, client, secret: SECRET }, adminB, formOf({ slug: 'mp-tenant-b', name: 'Tenant B' }), 'en');

    ctxA = (await resolveCtx(db, adminA, 'mp-tenant-a'))!;
    ctxB = (await resolveCtx(db, adminB, 'mp-tenant-b'))!;

    await exec(
      'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      ['m-cash-mp-a', ctxA.tenant.id, cashierA.id, 'cashier', 'active', now, now],
    );
    ctxCashierA = (await resolveCtx(db, cashierA, 'mp-tenant-a'))!;
  });

  it('reads and updates tenant module flags and records before/after audit atomically', async () => {
    const initial = await getModulesAndPartiesData(ctxA, { db, client });
    expect(initial.writable).toBe(true);
    expect(initial.modules).toEqual({
      donors: true,
      pledges: true,
      goods: true,
      loans: true,
      transfers: true,
      online_pay: true,
    });
    expect(initial.parties).toEqual([]);

    const updated = await updateTenantModules(ctxA, { db, client }, {
      donors: false,
      pledges: true,
      goods: false,
      loans: true,
      transfers: false,
      online_pay: true,
    });
    expect(updated).toEqual({
      ok: true,
      data: {
        donors: false,
        pledges: true,
        goods: false,
        loans: true,
        transfers: false,
        online_pay: true,
      },
    });

    // Fresh resolveCtx sees updated modules
    const freshCtx = (await resolveCtx(db, adminA, 'mp-tenant-a'))!;
    expect(freshCtx.tenant.modules).toEqual({
      donors: false,
      pledges: true,
      goods: false,
      loans: true,
      transfers: false,
      online_pay: true,
    });
    expect((await getModulesAndPartiesData(freshCtx, { db, client })).modules).toEqual(freshCtx.tenant.modules);

    // Tenant B remains untouched
    expect((await getModulesAndPartiesData(ctxB, { db, client })).modules).toEqual({
      donors: true,
      pledges: true,
      goods: true,
      loans: true,
      transfers: true,
      online_pay: true,
    });

    // Audit row written in same tx with before/after
    const logs = await createTenantDb(ctxA, { db, client }).listAudit({ action: 'settings.modules.update' });
    expect(logs).toHaveLength(1);
    const rawAudit = (
      await exec("SELECT before, after FROM audit_logs WHERE tenant_id = ? AND action = 'settings.modules.update'", [
        ctxA.tenant.id,
      ])
    ).rows[0]!;
    expect(JSON.parse(String(rawAudit.before))).toMatchObject({ donors: true, goods: true, transfers: true });
    expect(JSON.parse(String(rawAudit.after))).toMatchObject({ donors: false, goods: false, transfers: false });

    // Invalid partial payload rejected
    const bad = await updateTenantModules(ctxA, { db, client }, { donors: true });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe('INVALID_INPUT');
  });

  it('creates, updates, normalizes BD mobile, and soft-deactivates/reactivates parties with atomic audit rows', async () => {
    // Rejects invalid BD mobile and blank Unicode-whitespace name
    const badName = await createParty(ctxA, { db, client }, {
      type: 'person',
      name: '\u00A0\u200B  ',
    });
    expect(badName.ok).toBe(false);
    if (!badName.ok) {
      expect(badName.code).toBe('INVALID_INPUT');
      expect(badName.fieldErrors?.name).toEqual(['required']);
    }

    const badMobile = await createParty(ctxA, { db, client }, {
      type: 'person',
      name: 'Invalid Phone Person',
      mobile: '12345',
    });
    expect(badMobile.ok).toBe(false);
    if (!badMobile.ok) {
      expect(badMobile.code).toBe('INVALID_INPUT');
      expect(badMobile.fieldErrors?.mobile).toEqual(['invalidMobile']);
    }

    // Create with Bangla digits mobile
    const created = await createParty(ctxA, { db, client }, {
      type: 'person',
      name: '  Haji Abdur Rahim  ',
      nameBn: '  হাজী আব্দুর রহিম ',
      mobile: '০১৭১২-৩৪৫৬৭৮',
      address: 'Motijheel, Dhaka',
      notes: '  Trusted lender  ',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.data).toMatchObject({
      type: 'person',
      name: 'Haji Abdur Rahim',
      nameBn: 'হাজী আব্দুর রহিম',
      mobile: '+8801712345678',
      address: 'Motijheel, Dhaka',
      notes: 'Trusted lender',
      isActive: true,
    });

    // Update to bank and clear optional mobile/notes
    const updated = await updateParty(ctxA, { db, client }, {
      id: created.data.id,
      type: 'bank',
      name: 'Islami Bank Motijheel',
      nameBn: '',
      mobile: '  ',
      address: 'Dilkhusha C/A',
      notes: null,
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.data).toMatchObject({
      id: created.data.id,
      type: 'bank',
      name: 'Islami Bank Motijheel',
      nameBn: null,
      mobile: null,
      address: 'Dilkhusha C/A',
      notes: null,
      isActive: true,
    });

    // Soft deactivate & reactivate
    const deactivated = await togglePartyActive(ctxA, { db, client }, { id: created.data.id, isActive: false });
    expect(deactivated.ok).toBe(true);
    if (deactivated.ok) expect(deactivated.data.isActive).toBe(false);

    const reactivated = await togglePartyActive(ctxA, { db, client }, { id: created.data.id, isActive: true });
    expect(reactivated.ok).toBe(true);
    if (reactivated.ok) expect(reactivated.data.isActive).toBe(true);

    // Row still exists in DB (no hard delete)
    const allRows = await createTenantDb(ctxA, { db, client }).select(tables.parties);
    expect(allRows).toHaveLength(1);

    // Audit rows recorded for all 4 mutations
    const repo = createTenantDb(ctxA, { db, client });
    expect(await repo.listAudit({ action: 'party.create' })).toHaveLength(1);
    expect(await repo.listAudit({ action: 'party.update' })).toHaveLength(1);
    expect(await repo.listAudit({ action: 'party.deactivate' })).toHaveLength(1);
    expect(await repo.listAudit({ action: 'party.activate' })).toHaveLength(1);

    // Cross-tenant isolation: tenant B cannot read, update, or toggle tenant A's party
    expect((await getModulesAndPartiesData(ctxB, { db, client })).parties).toEqual([]);
    const crossUpdate = await updateParty(ctxB, { db, client }, {
      id: created.data.id,
      type: 'org',
      name: 'Hijacked',
    });
    expect(crossUpdate).toEqual({ ok: false, code: 'NOT_FOUND' });
    const crossToggle = await togglePartyActive(ctxB, { db, client }, { id: created.data.id, isActive: false });
    expect(crossToggle).toEqual({ ok: false, code: 'NOT_FOUND' });
  });

  it('enforces RBAC (fund.manage = inst_admin only) and suspended tenant fail-closed', async () => {
    await expect(getModulesAndPartiesData(ctxCashierA, { db, client })).rejects.toBeInstanceOf(AuthzError);
    expect(
      await updateTenantModules(ctxCashierA, { db, client }, {
        donors: true,
        pledges: true,
        goods: true,
        loans: true,
        transfers: true,
        online_pay: true,
      }),
    ).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(await createParty(ctxCashierA, { db, client }, { type: 'org', name: 'Blocked' })).toEqual({
      ok: false,
      code: 'FORBIDDEN',
    });

    // Suspended tenant: reads work, writes fail with TENANT_SUSPENDED
    await exec("UPDATE tenants SET status = 'suspended' WHERE id = ?", [ctxA.tenant.id]);
    const suspCtx = (await resolveCtx(db, adminA, 'mp-tenant-a'))!;
    expect(suspCtx.writable).toBe(false);
    expect((await getModulesAndPartiesData(suspCtx, { db, client })).writable).toBe(false);

    expect(
      await updateTenantModules(suspCtx, { db, client }, {
        donors: true,
        pledges: true,
        goods: true,
        loans: true,
        transfers: true,
        online_pay: true,
      }),
    ).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });
    expect(await createParty(suspCtx, { db, client }, { type: 'person', name: 'Suspended' })).toEqual({
      ok: false,
      code: 'TENANT_SUSPENDED',
    });
  });
});

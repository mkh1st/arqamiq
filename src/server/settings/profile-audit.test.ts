/**
 * Integration tests for P5-S04: institution profile updates, custom & historical slug protection,
 * optimistic concurrency, logo attachment ownership checks, admin-only audit log filtering/redaction,
 * and cross-tenant isolation.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { AUDIT_PAGE_SIZE, createTenantDb, resolveCtx, type Ctx, type CtxUser } from '@/db/repo';
import * as schema from '@/db/schema';
import { AuthzError } from '@/server/auth/rbac';
import { listInstitutionLogos, profileVersion, updateInstitutionProfile } from '@/server/tenants/profile';
import { createInstitution } from '@/server/tenants/signup';

const SECRET = 'test-secret-test-secret-test-secret-1234';
let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let seq = 0;
const now = Date.now();

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });

async function mkUser(name: string): Promise<CtxUser> {
  const id = `u-pa-${++seq}`;
  await exec(
    'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
    [id, name, `${id}@example.com`, now, now],
  );
  return { id, name, mobile: null, email: `${id}@example.com`, locale: 'bn' };
}

const formOf = (o: Record<string, string> = {}) => ({
  name: 'Noor Madrasa',
  nameBn: 'নূর মাদরাসা',
  mobile: '01712345678',
  email: '',
  address: 'Mirpur, Dhaka',
  idempotencyKey: `idem-pa-${++seq}-${Math.random().toString(36).slice(2, 10)}`,
  ...o,
});

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-prof-audit-'));
  client = createClient({ url: `file:${path.join(dir, 'pa.db').replace(/\\/g, '/')}` });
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

describe('P5-S04 institution profile & slug management', () => {
  it('updates profile fields, normalizes Bangla mobile, records audit before/after, and ignores no-op saves', async () => {
    const admin = await mkUser('Admin One');
    const created = await createInstitution({ db, client, secret: SECRET }, admin, formOf({ slug: 'noor-one' }), 'bn');
    expect(created).toMatchObject({ ok: true, slug: 'noor-one' });

    const ctx = (await resolveCtx(db, admin, 'noor-one'))!;
    const repo = createTenantDb(ctx, { db, client });
    const before = await repo.institutionProfile();
    const v1 = profileVersion(before);

    // No-op save writes zero extra audit rows
    const noop = await updateInstitutionProfile(ctx, { db, client }, {
      name: before.name,
      nameBn: before.nameBn ?? '',
      mobile: before.mobile,
      address: before.address,
      slug: before.slug,
      version: v1,
    });
    expect(noop).toEqual({ ok: true, slug: 'noor-one' });
    expect(await repo.listAudit({ action: 'tenant.profile.update' })).toHaveLength(0);

    // Edit fields + Bangla digits + new slug
    const updated = await updateInstitutionProfile(ctx, { db, client }, {
      name: 'Noor Complex',
      nameBn: 'নূর কমপ্লেক্স',
      mobile: '০১৮১২৩৪৫৬৭৮',
      address: 'Uttara, Dhaka',
      slug: 'noor-complex',
      version: v1,
    });
    expect(updated).toEqual({ ok: true, slug: 'noor-complex' });

    const after = await repo.institutionProfile();
    expect(after).toMatchObject({
      slug: 'noor-complex',
      name: 'Noor Complex',
      nameBn: 'নূর কমপ্লেক্স',
      mobile: '+8801812345678',
      address: 'Uttara, Dhaka',
    });

    // Stale version rejected
    const stale = await updateInstitutionProfile(ctx, { db, client }, {
      name: 'Stale Write',
      mobile: '01812345678',
      address: 'Uttara, Dhaka',
      slug: 'noor-complex',
      version: v1,
    });
    expect(stale).toEqual({ ok: false, code: 'PROFILE_CHANGED' });

    // Audit recorded atomically with before/after
    const logs = await repo.listAudit({ action: 'tenant.profile.update' });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      action: 'tenant.profile.update',
      actorUserId: admin.id,
      actorName: 'Admin One',
      profileBefore: { name: 'Noor Madrasa', mobile: '+8801712345678', slug: 'noor-one' },
      profileAfter: { name: 'Noor Complex', mobile: '+8801812345678', slug: 'noor-complex' },
    });
  });

  it('rejects reserved/invalid slugs, cross-tenant collisions, and allows switching back to own previous alias', async () => {
    const ownerA = await mkUser('Owner A');
    const ownerB = await mkUser('Owner B');
    await createInstitution({ db, client, secret: SECRET }, ownerA, formOf({ slug: 'alpha-one' }));
    await createInstitution({ db, client, secret: SECRET }, ownerB, formOf({ slug: 'beta-one' }));

    const ctxA = (await resolveCtx(db, ownerA, 'alpha-one'))!;
    const repoA = createTenantDb(ctxA, { db, client });
    const v1 = profileVersion(await repoA.institutionProfile());

    // Reserved or invalid slug on update
    for (const badSlug of ['admin', 'settings', 'ab', 'Bad_Slug', 'a--b']) {
      const res = await updateInstitutionProfile(ctxA, { db, client }, {
        name: 'Noor Madrasa',
        mobile: '01712345678',
        address: 'Dhaka',
        slug: badSlug,
        version: v1,
      });
      expect(res, badSlug).toMatchObject({ ok: false, code: 'INVALID_INPUT', fieldErrors: { slug: ['invalid'] } });
    }

    // Active slug of Tenant B is rejected as taken
    const collideB = await updateInstitutionProfile(ctxA, { db, client }, {
      name: 'Noor Madrasa',
      mobile: '01712345678',
      address: 'Dhaka',
      slug: 'beta-one',
      version: v1,
    });
    expect(collideB).toEqual({ ok: false, code: 'INVALID_INPUT', fieldErrors: { slug: ['taken'] } });

    // Rename alpha-one -> alpha-two, then back to alpha-one (own historical alias)
    const toTwo = await updateInstitutionProfile(ctxA, { db, client }, {
      name: 'Noor Madrasa',
      mobile: '01712345678',
      address: 'Dhaka',
      slug: 'alpha-two',
      version: v1,
    });
    expect(toTwo).toEqual({ ok: true, slug: 'alpha-two' });

    const v2 = profileVersion(await repoA.institutionProfile());
    const backToOne = await updateInstitutionProfile(ctxA, { db, client }, {
      name: 'Noor Madrasa',
      mobile: '01712345678',
      address: 'Dhaka',
      slug: 'alpha-one',
      version: v2,
    });
    expect(backToOne).toEqual({ ok: true, slug: 'alpha-one' });

    // Tenant B still cannot claim alpha-two (historical alias of A)
    const ctxB = (await resolveCtx(db, ownerB, 'beta-one'))!;
    const vB = profileVersion(await createTenantDb(ctxB, { db, client }).institutionProfile());
    const stealAlias = await updateInstitutionProfile(ctxB, { db, client }, {
      name: 'Beta',
      mobile: '01712345678',
      address: 'Dhaka',
      slug: 'alpha-two',
      version: vB,
    });
    expect(stealAlias).toEqual({ ok: false, code: 'INVALID_INPUT', fieldErrors: { slug: ['taken'] } });

    // Non-member resolves null (404 oracle protection) on both current and previous alias
    expect(await resolveCtx(db, ownerB, 'alpha-one')).toBeNull();
    expect(await resolveCtx(db, ownerB, 'alpha-two')).toBeNull();
    expect((await resolveCtx(db, ownerA, 'alpha-two'))?.tenant.slug).toBe('alpha-one');
  });

  it('validates logoAttachmentId ownership and enforces role + suspended tenant guards', async () => {
    const adminA = await mkUser('Logo Admin A');
    const adminB = await mkUser('Logo Admin B');
    await createInstitution({ db, client, secret: SECRET }, adminA, formOf({ slug: 'logo-a' }));
    await createInstitution({ db, client, secret: SECRET }, adminB, formOf({ slug: 'logo-b' }));

    const ctxA = (await resolveCtx(db, adminA, 'logo-a'))!;
    const ctxB = (await resolveCtx(db, adminB, 'logo-b'))!;
    const repoA = createTenantDb(ctxA, { db, client });
    const attA = 'att-a-logo-1';
    const attB = 'att-b-logo-1';
    const keyA = `${ctxA.tenant.id}/2026/11/01GZ0000000000000000000001.webp`;
    const keyB = `${ctxB.tenant.id}/2026/11/01GZ0000000000000000000002.webp`;

    await exec(
      'INSERT INTO attachments (id,tenant_id,entity_type,entity_id,r2_key,mime,size_bytes,uploaded_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [attA, ctxA.tenant.id, 'tenant', ctxA.tenant.id, keyA, 'image/webp', 1200, adminA.id, now],
    );
    await exec(
      'INSERT INTO attachments (id,tenant_id,entity_type,entity_id,r2_key,mime,size_bytes,uploaded_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [attB, ctxB.tenant.id, 'tenant', ctxB.tenant.id, keyB, 'image/webp', 1200, adminB.id, now],
    );

    const logos = await listInstitutionLogos(ctxA, { db, client });
    expect(logos.map((l) => l.id)).toEqual([attA]);

    const v1 = profileVersion(await repoA.institutionProfile());
    // Cross-tenant attachment rejected
    const cross = await updateInstitutionProfile(ctxA, { db, client }, {
      name: 'Noor Madrasa',
      mobile: '01712345678',
      address: 'Dhaka',
      slug: 'logo-a',
      logoAttachmentId: attB,
      version: v1,
    });
    expect(cross).toEqual({ ok: false, code: 'INVALID_INPUT', fieldErrors: { logoAttachmentId: ['invalid'] } });

    // Own logo accepted, audit logs logoReference (never raw r2_key)
    const setLogo = await updateInstitutionProfile(ctxA, { db, client }, {
      name: 'Noor Madrasa',
      mobile: '01712345678',
      address: 'Dhaka',
      slug: 'logo-a',
      logoAttachmentId: attA,
      version: v1,
    });
    expect(setLogo).toEqual({ ok: true, slug: 'logo-a' });
    const [logRow] = await repoA.listAudit({ action: 'tenant.profile.update' });
    expect(logRow?.profileAfter?.logoReference).toBeTruthy();
    expect(JSON.stringify(logRow)).not.toContain(keyA);

    // Suspended tenant & non-admin blocked
    const suspended: Ctx = Object.freeze({ ...ctxA, writable: false });
    await expect(updateInstitutionProfile(suspended, { db, client }, {})).rejects.toThrow(AuthzError);
    const cashier: Ctx = Object.freeze({ ...ctxA, role: 'cashier' });
    await expect(updateInstitutionProfile(cashier, { db, client }, {})).rejects.toThrow(AuthzError);
    await expect(listInstitutionLogos(cashier, { db, client })).rejects.toThrow(AuthzError);
  });
});

describe('P5-S04 admin audit log viewer & RBAC/isolation', () => {
  it('filters by actor, action, date range, paginates, redacts non-profile payloads, and blocks non-admins', async () => {
    const adminA = await mkUser('Audit Admin A');
    const cashierA = await mkUser('Audit Cashier A');
    const adminB = await mkUser('Audit Admin B');

    await createInstitution({ db, client, secret: SECRET }, adminA, formOf({ slug: 'audit-a' }));
    await createInstitution({ db, client, secret: SECRET }, adminB, formOf({ slug: 'audit-b' }));

    const ctxA = (await resolveCtx(db, adminA, 'audit-a'))!;
    const ctxB = (await resolveCtx(db, adminB, 'audit-b'))!;
    await exec(
      'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      ['m-cash-audit-a', ctxA.tenant.id, cashierA.id, 'cashier', 'active', now, now],
    );
    const ctxCashierA = (await resolveCtx(db, cashierA, 'audit-a'))!;

    // Non-admins blocked at repo layer
    for (const badCtx of [ctxCashierA, Object.freeze({ ...ctxA, role: 'collector' as const })]) {
      const badRepo = createTenantDb(badCtx, { db, client });
      await expect(badRepo.institutionProfile()).rejects.toMatchObject({ code: 'FORBIDDEN_FIELD' });
      await expect(badRepo.listAudit({})).rejects.toMatchObject({ code: 'FORBIDDEN_FIELD' });
      await expect(badRepo.listAuditActions()).rejects.toMatchObject({ code: 'FORBIDDEN_FIELD' });
    }

    // Seed sensitive / mixed audit rows for A and B
    const t0 = new Date('2026-11-10T06:00:00+06:00').getTime();
    const t1 = new Date('2026-11-15T12:00:00+06:00').getTime();
    await exec(
      'INSERT INTO audit_logs (id,tenant_id,actor_user_id,action,before,after,created_at) VALUES (?,?,?,?,?,?,?)',
      ['01AUD01', ctxA.tenant.id, cashierA.id, 'entry.post', JSON.stringify({ secret: 'top-secret-1' }), JSON.stringify({ password: 'p1', amount: 500 }), t0],
    );
    await exec(
      'INSERT INTO audit_logs (id,tenant_id,actor_user_id,action,before,after,created_at) VALUES (?,?,?,?,?,?,?)',
      ['01AUD02', ctxA.tenant.id, adminA.id, 'fund.update', null, JSON.stringify({ token: 'tok-leak' }), t1],
    );
    await exec(
      'INSERT INTO audit_logs (id,tenant_id,actor_user_id,action,after,created_at) VALUES (?,?,?,?,?,?)',
      ['01AUDB1', ctxB.tenant.id, adminB.id, 'tenant.b.only', JSON.stringify({ name: 'B' }), t1],
    );

    const repoA = createTenantDb(ctxA, { db, client });
    const actionsA = await repoA.listAuditActions();
    expect(actionsA).toContain('entry.post');
    expect(actionsA).toContain('fund.update');
    expect(actionsA).not.toContain('tenant.b.only');

    const allA = await repoA.listAudit({});
    expect(JSON.stringify(allA)).not.toContain('top-secret-1');
    expect(JSON.stringify(allA)).not.toContain('tok-leak');
    expect(allA.every((e) => e.action !== 'tenant.b.only')).toBe(true);

    const byActor = await repoA.listAudit({ actor: cashierA.id });
    expect(byActor.map((e) => e.id)).toEqual(['01AUD01']);

    const byAction = await repoA.listAudit({ action: 'fund.update' });
    expect(byAction.map((e) => e.id)).toEqual(['01AUD02']);

    const byDate = await repoA.listAudit({
      from: new Date('2026-11-15T00:00:00+06:00'),
      through: new Date('2026-11-16T00:00:00+06:00'),
    });
    expect(byDate.map((e) => e.id)).toEqual(['01AUD02']);

    // Pagination beyond AUDIT_PAGE_SIZE
    for (let i = 0; i < AUDIT_PAGE_SIZE + 2; i++) {
      await exec(
        'INSERT INTO audit_logs (id,tenant_id,actor_user_id,action,created_at) VALUES (?,?,?,?,?)',
        [`01PAGE${String(i).padStart(2, '0')}`, ctxA.tenant.id, adminA.id, 'bulk.event', t1 + i + 1],
      );
    }
    const page1 = await repoA.listAudit({ action: 'bulk.event' });
    expect(page1).toHaveLength(AUDIT_PAGE_SIZE + 1);
    const cursor = page1[AUDIT_PAGE_SIZE - 1]!.id;
    const page2 = await repoA.listAudit({ action: 'bulk.event', cursor });
    expect(page2).toHaveLength(2);

    // Tenant B sees zero of A's actions
    const repoB = createTenantDb(ctxB, { db, client });
    expect(await repoB.listAudit({ action: 'bulk.event' })).toEqual([]);
  });
});

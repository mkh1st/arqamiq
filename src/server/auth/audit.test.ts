/**
 * Audit log: written in the caller's transaction (commits and rolls back with it), actor vs effective user,
 * secrets redacted, append-only, tenant forced; and every auth event leaves exactly one row.
 * Real libSQL file with all migrations and triggers.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import * as schema from '@/db/schema';
import { createTenantDb, resolveCtx, tables, type Ctx, type CtxUser } from '@/db/repo';
import { audit, redact } from '@/server/audit';
import { createAuth } from './auth';
import { signIn, signOut, signUp, type AuthDeps } from './service';

const SECRET = 'test-secret-test-secret-test-secret-1234';
const GOOD = 'correct horse battery';
let dir: string;
let client: Client;
let db: AuthDeps['db'];
let auth: ReturnType<typeof createAuth>;
let n = 0;
const now = Date.now();

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];

let ctxA: Ctx;
let ctxB: Ctx;
let tdbA: ReturnType<typeof createTenantDb>;

async function mkUser(id: string): Promise<CtxUser> {
  await exec('INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)', [id, `User ${id}`, `${id}@x.com`, now, now]);
  return { id, name: `User ${id}`, mobile: null, email: `${id}@x.com`, locale: 'bn' };
}
async function mkTenant(id: string, slug: string, status = 'active') {
  await exec('INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', [id, slug, `T ${slug}`, '+8801700000000', 'Dhaka', status, 'u-owner', now, now]);
}
async function mkMember(tenantId: string, userId: string, role = 'inst_admin') {
  await exec('INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', [`m-${tenantId}-${userId}`, tenantId, userId, role, 'active', now, now]);
}

const fundInsert = (code: string) => ({ code, name: `Fund ${code}`, isRestricted: false, createdAt: new Date(), updatedAt: new Date() }) as never;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-audit-'));
  client = createClient({ url: `file:${path.join(dir, 'a.db').replace(/\\/g, '/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });
  auth = createAuth({ db, secret: SECRET, baseURL: 'http://localhost:3000', nextCookies: false });

  await mkUser('u-owner');
  const alice = await mkUser('u-alice');
  const bob = await mkUser('u-bob');
  await mkTenant('tA', 'masjid-a');
  await mkTenant('tB', 'madrasa-b');
  await mkMember('tA', alice.id);
  await mkMember('tB', bob.id);
  ctxA = (await resolveCtx(db, alice, 'masjid-a'))!;
  ctxB = (await resolveCtx(db, bob, 'madrasa-b'))!;
  tdbA = createTenantDb(ctxA, { db, client });
}, 60_000);

afterAll(async () => {
  client.close();
  await new Promise((r) => setTimeout(r, 200));
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp dir */ }
});

describe('audit() in the caller transaction', () => {
  it('commits with the mutation and records actor, effective user, tenant, before/after', async () => {
    const fund = await tdbA.write(async (w) => {
      const f = await w.insert(tables.funds, fundInsert('AUD1'));
      await audit(w, ctxA, { action: 'fund.create', entityType: 'fund', entityId: f.id, before: null, after: { code: 'AUD1' }, ipAddress: '1.2.3.4', userAgent: 'ua' });
      return f;
    });
    const r = await rows("SELECT * FROM audit_logs WHERE entity_id = ? AND action = 'fund.create'", [fund.id]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      tenant_id: 'tA', actor_user_id: 'u-alice', effective_user_id: 'u-alice', impersonation_session_id: null,
      entity_type: 'fund', ip_address: '1.2.3.4', user_agent: 'ua',
    });
    expect(JSON.parse(String(r[0]!.after))).toEqual({ code: 'AUD1' });
    expect(r[0]!.before).toBeNull();
  });

  it('is rolled back together with the mutation when the transaction fails', async () => {
    const before = (await rows('SELECT count(*) c FROM audit_logs'))[0]!.c;
    await expect(
      tdbA.write(async (w) => {
        await w.insert(tables.funds, fundInsert('ROLLED'));
        await audit(w, ctxA, { action: 'fund.create', entityType: 'fund', entityId: 'x', after: { code: 'ROLLED' } });
        throw new Error('boom after audit');
      }),
    ).rejects.toThrow('boom after audit');
    expect((await rows("SELECT id FROM funds WHERE code = 'ROLLED'")).length).toBe(0);
    expect((await rows('SELECT count(*) c FROM audit_logs'))[0]!.c).toBe(before);
  });

  it('a failing audit insert rolls the mutation back too (no change without its audit row)', async () => {
    await expect(
      tdbA.write(async (w) => {
        await w.insert(tables.funds, fundInsert('NOAUDIT'));
        await w.audit({ actorUserId: 'no-such-user', effectiveUserId: null, impersonationSessionId: null, action: 'x', entityType: null, entityId: null, before: null, after: null, ipAddress: null, userAgent: null });
      }),
    ).rejects.toThrow();
    expect((await rows("SELECT id FROM funds WHERE code = 'NOAUDIT'")).length).toBe(0);
  });

  it('forces tenant_id: a forged tenantId in the row cannot write into another tenant', async () => {
    await tdbA.write(async (w) => {
      await (w.audit as (r: unknown) => Promise<void>)({
        tenantId: 'tB', actorUserId: 'u-alice', effectiveUserId: 'u-alice', impersonationSessionId: null,
        action: 'forged.tenant', entityType: null, entityId: null, before: null, after: null, ipAddress: null, userAgent: null,
      });
    });
    expect((await rows("SELECT tenant_id FROM audit_logs WHERE action = 'forged.tenant'"))[0]!.tenant_id).toBe('tA');
  });

  it('records the real human as actor when effective user differs (impersonation shape)', async () => {
    const sa = { ...ctxA.user, id: 'u-owner' };
    const imp = Object.freeze({ ...ctxA, actor: Object.freeze(sa) });
    await tdbA.write(async (w) => {
      await audit(w, imp, { action: 'impersonated.write' });
    });
    const [r] = await rows("SELECT actor_user_id, effective_user_id FROM audit_logs WHERE action = 'impersonated.write'");
    expect(r).toEqual({ actor_user_id: 'u-owner', effective_user_id: 'u-alice' });
  });

  it('refused for a suspended tenant', async () => {
    await mkTenant('tS', 'suspended-s', 'suspended');
    await mkMember('tS', 'u-alice');
    const ctxS = (await resolveCtx(db, ctxA.user, 'suspended-s'))!;
    await expect(createTenantDb(ctxS, { db, client }).write(async (w) => audit(w, ctxS, { action: 'x' }))).rejects.toMatchObject({ code: 'TENANT_SUSPENDED' });
  });

  it('is append-only (triggers): no update, no delete', async () => {
    const [r] = await rows("SELECT id FROM audit_logs WHERE action = 'fund.create' LIMIT 1");
    await expect(exec('UPDATE audit_logs SET action = ? WHERE id = ?', ['tampered', r!.id])).rejects.toThrow(/AUDIT_IMMUTABLE/);
    await expect(exec('DELETE FROM audit_logs WHERE id = ?', [r!.id])).rejects.toThrow(/AUDIT_IMMUTABLE/);
  });

  it('cannot write for the wrong tenant context (B) into A', async () => {
    await createTenantDb(ctxB, { db, client }).write(async (w) => audit(w, ctxB, { action: 'b.event' }));
    expect((await rows("SELECT tenant_id FROM audit_logs WHERE action = 'b.event'"))[0]!.tenant_id).toBe('tB');
  });
});

describe('redact()', () => {
  it('replaces passwords, PINs, tokens, secrets and encrypted config at any depth, keeps the rest', () => {
    const out = redact({
      name: 'Rahim', password: 'p', newPassword: 'p2', pin: '123456', donorPin: '1', pinHash: 'h', sessionToken: 't', refresh_token: 'r',
      passcode: 'pc9', Pwd: 'pw9', cvv: '737', apiKey: 'k', client_secret: 's', Authorization: 'Bearer x', cookie: 'c', configEncrypted: 'enc',
      nested: { token: 't', list: [{ password: 'x', amount: 5 }], amount: 100 },
      when: new Date('2026-01-02T03:04:05Z'), skipped: undefined, shipping: 'ok', identifierHash: 'abc',
    }) as Record<string, unknown>;
    const json = JSON.stringify(out);
    for (const secret of ['"p"', '"p2"', '123456', '"h"', '"t"', '"r"', '"k"', 'pc9', 'pw9', '737', '"s"', 'Bearer', '"c"', '"enc"']) expect(json).not.toContain(secret);
    expect(out).toMatchObject({
      name: 'Rahim', password: '[redacted]', pin: '[redacted]', donorPin: '[redacted]', pinHash: '[redacted]', configEncrypted: '[redacted]',
      nested: { token: '[redacted]', list: [{ password: '[redacted]', amount: 5 }], amount: 100 },
      when: '2026-01-02T03:04:05.000Z', shipping: 'ok', identifierHash: 'abc',
    });
    expect('skipped' in out).toBe(false);
  });

  it('redacts through audit() on the way into the table', async () => {
    await tdbA.write(async (w) => audit(w, ctxA, { action: 'redact.check', before: { pin: '999999' }, after: { password: 'hunter2hunter2', token: 'abc' } }));
    const [r] = await rows("SELECT before, after FROM audit_logs WHERE action = 'redact.check'");
    expect(JSON.stringify(r)).not.toMatch(/999999|hunter2|abc/);
  });

  it('survives cycles and deep structures without throwing', () => {
    const a: Record<string, unknown> = { x: 1 };
    a.self = a;
    expect(() => redact(a)).not.toThrow();
  });
});

describe('auth events: exactly one audit row each, no secrets', () => {
  const mobile = () => `01${3 + (n % 7)}${String(10_000_000 + ++n * 7919).slice(-8)}`;
  const hdr = (o: Record<string, string> = {}) => new Headers({ 'x-forwarded-for': `10.9.${Math.floor(++n / 250)}.${n % 250}`, 'user-agent': 'vitest-agent', ...o });
  const deps = (headers = hdr()): AuthDeps => ({ auth, db, headers });
  const cookieHeader = (c: string[]) => c.map((x) => x.split(';')[0]).join('; ');
  const allAuthRows = async () => rows("SELECT * FROM audit_logs WHERE action LIKE 'auth.%'");

  it('sign-up -> one auth.signup row for the new user', async () => {
    const m = mobile();
    const r = await signUp(deps(), { name: 'Karim', identifier: m, password: GOOD });
    if (!r.ok) throw new Error('signup failed');
    const a = await rows("SELECT * FROM audit_logs WHERE action = 'auth.signup' AND actor_user_id = ?", [r.user.id]);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ tenant_id: null, effective_user_id: r.user.id, entity_type: 'user', entity_id: r.user.id, user_agent: 'vitest-agent' });
    expect(String(a[0]!.ip_address)).toMatch(/^10\.9\./);
  });

  it('sign-in success -> one auth.signin.success row; sign-out -> one auth.signout row', async () => {
    const m = mobile();
    const su = await signUp(deps(), { name: 'Salma', identifier: m, password: GOOD });
    if (!su.ok) throw new Error('signup failed');
    const si = await signIn(deps(), { identifier: m, password: GOOD });
    if (!si.ok) throw new Error('signin failed');
    expect(await rows("SELECT id FROM audit_logs WHERE action = 'auth.signin.success' AND actor_user_id = ?", [su.user.id])).toHaveLength(1);

    const out = await signOut(deps(hdr({ cookie: cookieHeader(si.setCookies) })));
    expect(out.ok).toBe(true);
    expect(await rows("SELECT id FROM audit_logs WHERE action = 'auth.signout' AND actor_user_id = ?", [su.user.id])).toHaveLength(1);
    // signing out with no session (already out) writes nothing
    const before = (await allAuthRows()).length;
    await signOut(deps());
    expect((await allAuthRows()).length).toBe(before);
  });

  it('sign-in failure (wrong password, unknown account, unparseable input) -> one failure row each, hashed identifier only', async () => {
    const m = mobile();
    const su = await signUp(deps(), { name: 'Nasir', identifier: m, password: GOOD });
    if (!su.ok) throw new Error('signup failed');
    const ghost = mobile();
    const count = async () => (await rows("SELECT count(*) c FROM audit_logs WHERE action = 'auth.signin.failure'"))[0]!.c as number;

    let c0 = await count();
    expect((await signIn(deps(), { identifier: m, password: 'wrong password!' })).ok).toBe(false);
    expect(await count()).toBe(c0 + 1);
    c0 = await count();
    expect((await signIn(deps(), { identifier: ghost, password: GOOD })).ok).toBe(false);
    expect(await count()).toBe(c0 + 1);
    c0 = await count();
    expect((await signIn(deps(), { identifier: 'not a number', password: GOOD })).ok).toBe(false);
    expect(await count()).toBe(c0 + 1);

    const fails = await rows("SELECT * FROM audit_logs WHERE action = 'auth.signin.failure'");
    const blob = JSON.stringify(fails);
    expect(blob).not.toContain(m.slice(1));
    expect(blob).not.toContain(ghost.slice(1));
    expect(blob).not.toContain('wrong password');
    expect(blob).not.toContain(GOOD);
    expect(fails.every((f) => f.actor_user_id === null)).toBe(true); // no account-existence oracle in the log
    expect(blob).toMatch(/signin:id:[0-9a-f]{32}/);
  });

  it('lockout -> exactly ONE auth.signin.lockout row however many blocked attempts follow', async () => {
    const m = mobile();
    const su = await signUp(deps(), { name: 'Lock', identifier: m, password: GOOD });
    if (!su.ok) throw new Error('signup failed');
    for (let i = 0; i < 5; i++) expect((await signIn(deps(), { identifier: m, password: 'wrong password!' })).ok).toBe(false);
    const locked = await signIn(deps(), { identifier: m, password: 'wrong password!' });
    expect(locked).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    await signIn(deps(), { identifier: m, password: GOOD }); // still blocked, even with the right password
    await signIn(deps(), { identifier: m, password: GOOD });

    const key = JSON.stringify(
      (await rows("SELECT after FROM audit_logs WHERE action = 'auth.signin.failure' ORDER BY created_at DESC LIMIT 1"))[0],
    );
    const hash = /signin:id:[0-9a-f]{32}/.exec(key)![0];
    const lock = await rows("SELECT * FROM audit_logs WHERE action = 'auth.signin.lockout' AND after LIKE ?", [`%${hash}%`]);
    expect(lock).toHaveLength(1);
    expect(JSON.parse(String(lock[0]!.after))).toMatchObject({ scope: 'account', identifierHash: hash });
    expect(
      (await rows("SELECT id FROM audit_logs WHERE action = 'auth.signin.failure' AND after LIKE ?", [`%${hash}%`])).length,
    ).toBe(5);
  });

  it('no auth audit row anywhere contains a password, session token, raw mobile or the synthetic e-mail', async () => {
    const blob = JSON.stringify(await allAuthRows());
    expect(blob).not.toContain(GOOD);
    expect(blob).not.toContain('phone.arqamiq.app');
    expect(blob).not.toContain('+8801');
    expect(blob).not.toMatch(/token|password/i);
  });

  it('an audit failure never blocks sign-in', async () => {
    const m = mobile();
    const su = await signUp(deps(), { name: 'Fail Open', identifier: m, password: GOOD });
    if (!su.ok) throw new Error('signup failed');
    await exec('CREATE TRIGGER zz_block_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, \'blocked\'); END');
    try {
      const si = await signIn(deps(), { identifier: m, password: GOOD });
      expect(si.ok).toBe(true);
    } finally {
      await exec('DROP TRIGGER zz_block_audit');
    }
  });
});

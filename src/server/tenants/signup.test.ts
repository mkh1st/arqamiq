/**
 * Institution creation: one transaction for tenant + admin membership + seed + audit, idempotent, rate limited,
 * safe slugs. Real libSQL file with all migrations and triggers.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { createTenantDb, resolveCtx, tables } from '@/db/repo';
import * as schema from '@/db/schema';
import { SEED_FUNDS, SEED_HEADS, SYSTEM_HEADS, seedTenant } from '@/db/seed';
import { withWrite } from '@/db/write';
import {
  ALL_MODULES_ENABLED,
  INSTITUTION_PRESETS,
  INSTITUTION_TYPES,
  MODULE_KEYS,
  resolveTenantModules,
} from './presets';
import { CREATE_LIMIT, RESERVED_SLUGS, createInstitution, landingFor, listMyInstitutions, receiptPrefixOf, slugBase } from './signup';

const SECRET = 'test-secret-test-secret-test-secret-1234';
let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
let n = 0;
const now = Date.now();

const exec = (sql: string, args: unknown[] = []) => client.execute({ sql, args: args as never });
const rows = async (sql: string, args: unknown[] = []) => (await exec(sql, args)).rows as unknown as Record<string, unknown>[];
const count = async (table: string, tenantId: string) => Number((await rows(`SELECT count(*) c FROM ${table} WHERE tenant_id = ?`, [tenantId]))[0]!.c);
const deps = () => ({ db, client, secret: SECRET });

async function mkUser(): Promise<{ id: string; name: string; mobile: null; email: string; locale: 'bn' }> {
  const id = `u-${++n}-${Math.random().toString(36).slice(2, 8)}`;
  await exec('INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)', [id, `User ${id}`, `${id}@x.com`, now, now]);
  return { id, name: `User ${id}`, mobile: null, email: `${id}@x.com`, locale: 'bn' };
}
const key = () => `key-${++n}-${Math.random().toString(36).slice(2, 12)}`;
const form = (o: Record<string, string> = {}) => ({ name: 'Al Amin Madrasa', nameBn: 'আল আমীন মাদরাসা', mobile: '01712345678', email: '', address: 'Mirpur, Dhaka', idempotencyKey: key(), ...o });

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-inst-'));
  client = createClient({ url: pathToFileURL(path.join(dir, 'i.db')).href });
  await migrateDb(client);
  db = drizzle(client, { schema });
}, 60_000);

afterAll(async () => {
  client.close();
  await new Promise((r) => setTimeout(r, 200));
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp dir */ }
});

describe('createInstitution: what a new institution gets', () => {
  it('tenant, inst_admin membership, 3 funds, cash box, heads, sub-types and an audit row', async () => {
    const u = await mkUser();
    const r = await createInstitution(deps(), u, form({ email: 'Office@Example.com' }), 'bn');
    expect(r).toMatchObject({ ok: true, replay: false, slug: 'al-amin-madrasa' });
    if (!r.ok) return;

    const [t] = await rows('SELECT * FROM tenants WHERE slug = ?', [r.slug]);
    expect(t).toMatchObject({ type: 'madrasah', name: 'Al Amin Madrasa', name_bn: 'আল আমীন মাদরাসা', mobile: '+8801712345678', email: 'office@example.com', receipt_prefix: 'AAM', default_locale: 'bn', status: 'active', created_by: u.id });
    expect(JSON.parse(String(t!.settings))).toMatchObject({ modules: ALL_MODULES_ENABLED });
    const tid = String(t!.id);

    expect(await rows('SELECT user_id, role, status FROM memberships WHERE tenant_id = ?', [tid])).toEqual([{ user_id: u.id, role: 'inst_admin', status: 'active' }]);
    expect(await rows('SELECT donor_code, name, email, is_active FROM donors WHERE tenant_id = ?', [tid])).toEqual([
      { donor_code: 'D-0001', name: u.name, email: u.email, is_active: 1 },
    ]);

    const funds = await rows('SELECT code, name, name_bn, is_default, is_restricted, is_system, is_active FROM funds WHERE tenant_id = ? ORDER BY sort_order', [tid]);
    expect(funds.map((f) => f.code)).toEqual(['GF', 'MF', 'FF']);
    expect(funds.map((f) => [f.is_default, f.is_restricted])).toEqual([[1, 0], [0, 1], [0, 0]]); // GF default, MF restricted
    expect(funds.every((f) => f.name_bn && f.is_system === 1 && f.is_active === 1)).toBe(true);

    expect(await rows('SELECT type, label FROM payment_methods WHERE tenant_id = ?', [tid])).toEqual([{ type: 'cash', label: 'Cash Box' }]);

    const heads = await rows('SELECT kind, code, name_bn, is_system, scope FROM heads WHERE tenant_id = ?', [tid]);
    expect(heads).toHaveLength(SEED_HEADS.length);
    expect(heads.filter((h) => h.is_system === 1).map((h) => h.code).sort()).toEqual(['GATEWAY_FEE', 'GOODS_DIST', 'GOODS_GAIN', 'GOODS_LOSS']);
    expect(heads.find((h) => h.code === 'GOODS_GAIN')!.kind).toBe('income');
    expect(heads.every((h) => h.name_bn && h.scope === 'global')).toBe(true);
    expect(heads.filter((h) => h.is_system === 0 && h.kind === 'income')).toHaveLength(2);
    expect(heads.filter((h) => h.is_system === 0 && h.kind === 'expense')).toHaveLength(6);

    const subs = await rows('SELECT h.code hc, s.code, s.name_bn FROM head_subtypes s JOIN heads h ON h.id = s.head_id WHERE s.tenant_id = ?', [tid]);
    expect(subs.filter((s) => s.hc === 'DONATION').map((s) => s.code).sort()).toEqual(['FITRA', 'MANNAT', 'ONE_TIME', 'SADAQAH', 'ZAKAT']);
    expect(subs.filter((s) => s.hc === 'OFFICE_INCOME')).toHaveLength(5);
    expect(subs.every((s) => s.name_bn)).toBe(true);

    const [a] = await rows("SELECT actor_user_id, effective_user_id, entity_id, after FROM audit_logs WHERE tenant_id = ? AND action = 'tenant.create'", [tid]);
    expect(a).toMatchObject({ actor_user_id: u.id, effective_user_id: u.id, entity_id: tid });
    expect(JSON.parse(String(a!.after))).toEqual({ slug: r.slug, type: 'madrasah', modules: ALL_MODULES_ENABLED });
    expect(String(a!.after)).not.toContain('1712345678'); // no phone number in the audit payload

    // the creator can use it straight away: context resolves, repo shows exactly the 3 funds
    const ctx = (await resolveCtx(db, u, r.slug))!;
    expect(ctx.role).toBe('inst_admin');
    expect(ctx.tenant.type).toBe('madrasah');
    expect(ctx.tenant.modules).toEqual(ALL_MODULES_ENABLED);
    expect((await createTenantDb(ctx, { db, client }).select(tables.funds)).map((f) => f.code).sort()).toEqual(['FF', 'GF', 'MF']);
    expect(await listMyInstitutions(db, u.id)).toEqual([
      {
        hasLogo: false,
        slug: r.slug,
        name: 'Al Amin Madrasa',
        nameBn: 'আল আমীন মাদরাসা',
        role: 'inst_admin',
        type: 'madrasah',
        modules: ALL_MODULES_ENABLED,
      },
    ]);
  });

  it('English locale is stored as the default language of the tenant', async () => {
    const r = await createInstitution(deps(), await mkUser(), form({ name: 'Nur Mosque' }), 'en');
    if (!r.ok) throw new Error('failed');
    expect((await rows('SELECT default_locale FROM tenants WHERE slug = ?', [r.slug]))[0]!.default_locale).toBe('en');
  });
});

describe('idempotency', () => {
  it('the same key twice returns the same institution and creates nothing more', async () => {
    const u = await mkUser();
    const body = form({ name: 'Idem Orphanage' });
    const a = await createInstitution(deps(), u, body);
    const b = await createInstitution(deps(), u, body);
    expect(a.ok && b.ok && a.slug === b.slug && !a.replay && b.replay).toBe(true);
    expect((await rows('SELECT id FROM tenants WHERE created_by = ?', [u.id])).length).toBe(1);
  });

  it('two simultaneous submits with one key create ONE institution', async () => {
    const u = await mkUser();
    const body = form({ name: 'Race Trust' });
    const [a, b] = await Promise.all([createInstitution(deps(), u, body), createInstitution(deps(), u, body)]);
    expect(a.ok && b.ok && a.slug === b.slug).toBe(true);
    expect((await rows('SELECT id FROM tenants WHERE created_by = ?', [u.id])).length).toBe(1);
  });

  it('the key is private to its creator: another person with the same key gets their own institution', async () => {
    const body = form({ name: 'Shared Key School' });
    const a = await createInstitution(deps(), await mkUser(), body);
    const b = await createInstitution(deps(), await mkUser(), body);
    expect(a.ok && b.ok && a.slug !== b.slug && !b.replay).toBe(true);
  });

  it('seedTenant twice changes nothing; it restores missing rows and never overwrites edited names', async () => {
    const r = await createInstitution(deps(), await mkUser(), form({ name: 'Seed Twice' }));
    if (!r.ok) throw new Error('failed');
    const tid = String((await rows('SELECT id FROM tenants WHERE slug = ?', [r.slug]))[0]!.id);
    const snap = async () => ({ f: await count('funds', tid), h: await count('heads', tid), s: await count('head_subtypes', tid), p: await count('payment_methods', tid) });
    const before = await snap();
    await withWrite(client, (tx) => seedTenant(tx, tid));
    await withWrite(client, (tx) => seedTenant(tx, tid));
    expect(await snap()).toEqual(before);

    await exec("UPDATE funds SET name = 'Our own name' WHERE tenant_id = ? AND code = 'GF'", [tid]);
    await exec("DELETE FROM head_subtypes WHERE tenant_id = ? AND code = 'ZAKAT'", [tid]);
    await withWrite(client, (tx) => seedTenant(tx, tid));
    expect((await rows("SELECT name FROM funds WHERE tenant_id = ? AND code = 'GF'", [tid]))[0]!.name).toBe('Our own name');
    expect(await snap()).toEqual(before); // the deleted sub-type is back
  });

  it('the seed catalogue has the three funds the product promises', () => {
    expect(SEED_FUNDS.map((f) => f.code)).toEqual(['GF', 'MF', 'FF']);
  });
});

describe('atomicity: a failure mid-seed leaves no rows at all', () => {
  it('a failing seed rolls back tenant, membership, funds, heads and audit; the user can retry', async () => {
    const u = await mkUser();
    const body = form({ name: 'Doomed Hifz School' });
    await exec("CREATE TRIGGER zz_fail_seed BEFORE INSERT ON head_subtypes BEGIN SELECT RAISE(ABORT, 'boom'); END");
    let failed;
    try {
      failed = await createInstitution(deps(), u, body);
    } finally {
      await exec('DROP TRIGGER zz_fail_seed');
    }
    expect(failed).toEqual({ ok: false, code: 'SERVER_ERROR' });
    expect(await rows('SELECT id FROM tenants WHERE created_by = ?', [u.id])).toHaveLength(0);
    expect(await rows('SELECT id FROM memberships WHERE user_id = ?', [u.id])).toHaveLength(0);
    expect(await rows("SELECT id FROM audit_logs WHERE actor_user_id = ? AND action = 'tenant.create'", [u.id])).toHaveLength(0);
    expect(await rows("SELECT id FROM funds WHERE tenant_id NOT IN (SELECT id FROM tenants)")).toHaveLength(0);

    const retry = await createInstitution(deps(), u, body); // same key: nothing half-built blocks it
    expect(retry).toMatchObject({ ok: true, replay: false });
  });
});

describe('slugs and prefixes', () => {
  it('same name three times: al-x, al-x-2, al-x-3 (unique)', async () => {
    const slugs: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await createInstitution(deps(), await mkUser(), form({ name: 'Collide Mosque' }));
      if (!r.ok) throw new Error('failed');
      slugs.push(r.slug);
    }
    expect(slugs).toEqual(['collide-mosque', 'collide-mosque-2', 'collide-mosque-3']);
  });

  it.each(['আল আমীন', 'Admin', 'API', 'me', 'ab', '!!!', ' Login '])('%j never becomes a reserved or empty slug', async (name) => {
    const r = await createInstitution(deps(), await mkUser(), form({ name }));
    if (!r.ok) throw new Error('failed');
    expect(r.slug).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/); // same rule resolveCtx enforces
    expect(RESERVED_SLUGS.has(r.slug)).toBe(false);
  });

  it('slugBase / receiptPrefixOf', () => {
    expect(slugBase('Dār-ul Ulūm  Madrasa!')).toBe('dar-ul-ulum-madrasa');
    expect(slugBase('x'.repeat(100))).toHaveLength(40);
    expect(slugBase('আল আমীন')).toBe('inst');
    expect(receiptPrefixOf('Al Amin Madrasa')).toBe('AAM');
    expect(receiptPrefixOf('Nur Jame Masjid Complex Trust')).toBe('NJMC');
    expect(receiptPrefixOf('আল আমীন')).toBe('AQ');
    expect(receiptPrefixOf('Nur')).toBe('AQ');
  });
});

describe('validation: refused before any write', () => {
  it.each([
    [{ name: '' }, 'name'],
    [{ name: '   ' }, 'name'],
    [{ name: 'x'.repeat(101) }, 'name'],
    [{ mobile: '12345' }, 'mobile'],
    [{ mobile: '' }, 'mobile'],
    [{ email: 'not-an-email' }, 'email'],
    [{ address: '' }, 'address'],
    [{ address: 'x'.repeat(301) }, 'address'],
    [{ idempotencyKey: 'short' }, 'idempotencyKey'],
    [{ idempotencyKey: 'has spaces and ; chars' }, 'idempotencyKey'],
  ])('%j -> error on %s, nothing created', async (patch, field) => {
    const u = await mkUser();
    const r = await createInstitution(deps(), u, form(patch));
    expect(r.ok).toBe(false);
    if (r.ok || r.code !== 'INVALID_INPUT') throw new Error('expected INVALID_INPUT');
    expect(Object.keys(r.fieldErrors)).toContain(field);
    expect(await rows('SELECT id FROM tenants WHERE created_by = ?', [u.id])).toHaveLength(0);
  });

  it('accepts a Bangla-digit mobile and an email, and ignores unknown fields (no mass assignment)', async () => {
    const u = await mkUser();
    const r = await createInstitution(deps(), u, { ...form({ mobile: '০১৭১২৩৪৫৬৭৮' }), status: 'suspended', createdBy: 'someone-else', receiptPrefix: 'HACK' });
    if (!r.ok) throw new Error('failed');
    const [t] = await rows('SELECT mobile, status, created_by, receipt_prefix FROM tenants WHERE slug = ?', [r.slug]);
    expect(t).toEqual({ mobile: '+8801712345678', status: 'active', created_by: u.id, receipt_prefix: 'AAM' });
  });

  it('garbage input of any type never throws', async () => {
    for (const bad of [null, undefined, 5, 'x', [], { name: {} }]) expect((await createInstitution(deps(), await mkUser(), bad)).ok).toBe(false);
  });
});

describe('rate limit', () => {
  it(`${CREATE_LIMIT.max} institutions per hour per person, then RATE_LIMITED; another person is unaffected`, async () => {
    const u = await mkUser();
    for (let i = 0; i < CREATE_LIMIT.max; i++) expect((await createInstitution(deps(), u, form({ name: `Limit ${i} Trust` }))).ok).toBe(true);
    const blocked = await createInstitution(deps(), u, form({ name: 'Limit Over Trust' }));
    expect(blocked).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    expect(await rows("SELECT id FROM tenants WHERE name = 'Limit Over Trust'")).toHaveLength(0);
    expect((await createInstitution(deps(), await mkUser(), form({ name: 'Other Person Trust' }))).ok).toBe(true);
  });
});

describe('landingFor: where a signed-in person starts', () => {
  it('sends an active Super Admin to the platform console', async () => {
    const u = await mkUser();
    await exec('UPDATE users SET is_super_admin = 1 WHERE id = ?', [u.id]);
    expect(await landingFor(db, u.id)).toBe('/admin');
    await exec('UPDATE users SET is_active = 0 WHERE id = ?', [u.id]);
    expect(await landingFor(db, u.id)).toBe('/institution/new');
  });

  it('none -> create form, one -> its workspace, two -> /me; invited -> /me and disabled -> /institution/new (neither enters /t/<slug>)', async () => {
    const u = await mkUser();
    expect(await landingFor(db, u.id)).toBe('/institution/new');

    const a = await createInstitution(deps(), u, form({ name: 'Land One' }));
    if (!a.ok) throw new Error('failed');
    expect(await landingFor(db, u.id)).toBe(`/t/${a.slug}`);

    const b = await createInstitution(deps(), u, form({ name: 'Land Two' }));
    if (!b.ok) throw new Error('failed');
    expect(await landingFor(db, u.id)).toBe('/me');

    // someone else's institutions never leak into this person's landing
    const v = await mkUser();
    expect(await landingFor(db, v.id)).toBe('/institution/new');
    const [t] = await rows('SELECT id FROM tenants WHERE slug = ?', [a.slug]);
    for (const [status, expectedLanding] of [
      ['invited', '/me'],
      ['disabled', '/institution/new'],
    ] as const) {
      await exec('INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', [`m-${status}-${v.id}`, t!.id, v.id, 'cashier', status, now, now]);
      expect(await landingFor(db, v.id)).toBe(expectedLanding);
      await exec('DELETE FROM memberships WHERE id = ?', [`m-${status}-${v.id}`]);
    }
  });

  it('the target is always a fixed internal path (slugs are validated at creation)', async () => {
    const u = await mkUser();
    const r = await createInstitution(deps(), u, form({ name: 'Slash//..\Evil' }));
    if (!r.ok) throw new Error('failed');
    expect(await landingFor(db, u.id)).toMatch(/^\/t\/[a-z0-9][a-z0-9-]*$/);
  });
});

it('reserves custom names and keeps former URLs private to their institution', async () => {
  const owner = await mkUser();
  const other = await mkUser();
  const created = await createInstitution(deps(), owner, form({ slug: 'custom-institution' }));
  expect(created).toMatchObject({ ok: true, slug: 'custom-institution' });
  const ctx = (await resolveCtx(db, owner, 'custom-institution'))!;
  const { profileVersion, updateInstitutionProfile } = await import('./profile');
  const repo = createTenantDb(ctx, { db, client });
  const version = profileVersion(await repo.institutionProfile());
  const profile = { name: 'Corrected Institution', mobile: '01712345678', address: 'Dhaka', slug: 'renamed-institution', version };
  const forbidden = { ...ctx, role: 'cashier' as const };
  await expect(updateInstitutionProfile(forbidden, { db, client }, profile)).rejects.toThrow('FORBIDDEN');
  await expect(updateInstitutionProfile(ctx, { db, client }, profile)).resolves.toMatchObject({ ok: true, slug: 'renamed-institution' });
  await expect(updateInstitutionProfile(ctx, { db, client }, profile)).resolves.toEqual({ ok: false, code: 'PROFILE_CHANGED' });
  expect((await resolveCtx(db, owner, 'custom-institution'))?.tenant.slug).toBe('renamed-institution');
  expect(await resolveCtx(db, other, 'custom-institution')).toBeNull();
  expect(await createInstitution(deps(), other, form({ slug: 'custom-institution' }))).toMatchObject({
    ok: false, fieldErrors: { slug: ['taken'] },
  });
  expect(await createInstitution(deps(), other, form({ slug: 'admin' }))).toMatchObject({
    ok: false, fieldErrors: { slug: ['invalid'] },
  });
  const audit = await createTenantDb(ctx, { db, client }).listAudit({ action: 'tenant.profile.update' });
  expect(audit).toMatchObject([{ actorUserId: owner.id, profileBefore: { slug: 'custom-institution' }, profileAfter: { slug: 'renamed-institution' } }]);
  const rival = await createInstitution(deps(), other, form({ slug: 'rival-institution' }));
  expect(rival.ok).toBe(true);
  const rivalCtx = (await resolveCtx(db, other, 'rival-institution'))!;
  expect(await createTenantDb(rivalCtx, { db, client }).listAudit({ action: 'tenant.profile.update' })).toEqual([]);
  await expect(exec("UPDATE tenants SET slug = 'custom-institution' WHERE id = ?", [rivalCtx.tenant.id])).rejects.toThrow('TENANT:SLUG_TAKEN');
});

describe('institution type presets (P2-S05)', () => {
  it('schema INSTITUTION_TYPES matches presets INSTITUTION_TYPES and every preset has bilingual labels', () => {
    expect(INSTITUTION_TYPES).toEqual(schema.INSTITUTION_TYPES);
    expect(INSTITUTION_TYPES).toHaveLength(8);
    for (const type of INSTITUTION_TYPES) {
      const p = INSTITUTION_PRESETS[type];
      expect(p.type).toBe(type);
      expect(p.label.en.length).toBeGreaterThan(0);
      expect(p.label.bn.length).toBeGreaterThan(0);
      expect(p.funds.filter((f) => f.isDefault)).toHaveLength(1);
      expect(p.heads.some((h) => h.kind === 'income')).toBe(true);
      expect(p.heads.some((h) => h.kind === 'expense')).toBe(true);
    }
  });

  it.each(INSTITUTION_TYPES)('creates %s preset with its funds, heads, subtypes, system heads, cash box, and modules', async (type) => {
    const preset = INSTITUTION_PRESETS[type];
    const u = await mkUser();
    const r = await createInstitution(deps(), u, form({ type, name: `${type} Org` }), 'en');
    expect(r).toMatchObject({ ok: true, replay: false });
    if (!r.ok) return;

    const [t] = await rows('SELECT id, type, settings FROM tenants WHERE slug = ?', [r.slug]);
    expect(t!.type).toBe(type);
    const tid = String(t!.id);
    expect(JSON.parse(String(t!.settings))).toMatchObject({ modules: preset.modules });

    const funds = await rows('SELECT code, name, name_bn, is_default, is_restricted, is_system FROM funds WHERE tenant_id = ? ORDER BY sort_order', [tid]);
    expect(funds.map((f) => f.code)).toEqual(preset.funds.map((f) => f.code));
    expect(funds.map((f) => [f.is_default === 1, f.is_restricted === 1])).toEqual(preset.funds.map((f) => [f.isDefault, f.isRestricted]));
    expect(funds.every((f) => f.name_bn && f.is_system === 1)).toBe(true);

    expect(await rows('SELECT type, label FROM payment_methods WHERE tenant_id = ?', [tid])).toEqual([{ type: 'cash', label: 'Cash Box' }]);

    const heads = await rows('SELECT code, kind, is_system, name_bn FROM heads WHERE tenant_id = ? ORDER BY sort_order', [tid]);
    expect(heads.map((h) => h.code)).toEqual([...preset.heads.map((h) => h.code), ...SYSTEM_HEADS.map((h) => h.code)]);
    expect(heads.every((h) => Boolean(h.name_bn))).toBe(true);

    const subs = await rows('SELECT h.code hc, s.code sc FROM head_subtypes s JOIN heads h ON h.id = s.head_id WHERE s.tenant_id = ?', [tid]);
    const expectedSubCount = preset.heads.reduce((sum, h) => sum + (h.subtypes?.length ?? 0), 0);
    expect(subs).toHaveLength(expectedSubCount);

    const ctx = (await resolveCtx(db, u, r.slug))!;
    expect(ctx.tenant.type).toBe(type);
    expect(ctx.tenant.modules).toEqual(preset.modules);

    const listed = await listMyInstitutions(db, u.id);
    expect(listed).toEqual([
      {
        hasLogo: false,
        slug: r.slug,
        name: `${type} Org`,
        nameBn: 'আল আমীন মাদরাসা',
        role: 'inst_admin',
        type,
        modules: preset.modules,
      },
    ]);
  });

  it('shop preset has one Business fund (BIZ) and disables donors/pledges/transfers', async () => {
    const u = await mkUser();
    const r = await createInstitution(deps(), u, form({ type: 'shop', name: 'Bismillah Store' }));
    if (!r.ok) throw new Error('failed');
    const ctx = (await resolveCtx(db, u, r.slug))!;
    const funds = await createTenantDb(ctx, { db, client }).select(tables.funds);
    expect(funds.map((f) => f.code)).toEqual(['BIZ']);
    expect(funds[0]!.isDefault).toBe(true);
    expect(funds[0]!.isRestricted).toBe(false);
    expect(ctx.tenant.modules).toEqual({
      donors: false,
      pledges: false,
      goods: false,
      loans: true,
      transfers: false,
      online_pay: true,
    });
  });

  it('madrasah and orphanage get GF, restricted MF, FF and all modules enabled', () => {
    for (const type of ['madrasah', 'orphanage'] as const) {
      const p = INSTITUTION_PRESETS[type];
      expect(p.funds.map((f) => [f.code, f.isDefault, f.isRestricted])).toEqual([
        ['GF', true, false],
        ['MF', false, true],
        ['FF', false, false],
      ]);
      expect(p.modules).toEqual(ALL_MODULES_ENABLED);
    }
  });

  it('seedTenant idempotency works for non-madrasah presets and preserves edited names', async () => {
    const u = await mkUser();
    const r = await createInstitution(deps(), u, form({ type: 'shop', name: 'Idem Shop' }));
    if (!r.ok) throw new Error('failed');
    const tid = String((await rows('SELECT id FROM tenants WHERE slug = ?', [r.slug]))[0]!.id);
    const snap = async () => ({ f: await count('funds', tid), h: await count('heads', tid), s: await count('head_subtypes', tid), p: await count('payment_methods', tid) });
    const before = await snap();

    await withWrite(client, (tx) => seedTenant(tx, tid, 'shop'));
    await exec("UPDATE funds SET name = 'Custom Biz' WHERE tenant_id = ? AND code = 'BIZ'", [tid]);
    await withWrite(client, (tx) => seedTenant(tx, tid, 'shop'));
    expect((await rows("SELECT name FROM funds WHERE tenant_id = ? AND code = 'BIZ'", [tid]))[0]!.name).toBe('Custom Biz');
    expect(await snap()).toEqual(before);
  });

  it('omitted or blank type defaults to madrasah; invalid type is rejected cleanly', async () => {
    const u = await mkUser();
    const blank = await createInstitution(deps(), u, form({ type: '', name: 'Blank Type Org' }));
    expect(blank).toMatchObject({ ok: true });
    if (blank.ok) {
      const [t] = await rows('SELECT type FROM tenants WHERE slug = ?', [blank.slug]);
      expect(t!.type).toBe('madrasah');
    }

    const bad = await createInstitution(deps(), u, form({ type: 'invalid_preset', name: 'Bad Type Org' }));
    expect(bad).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    if (!bad.ok && bad.code === 'INVALID_INPUT') {
      expect(Object.keys(bad.fieldErrors)).toContain('type');
    }
    expect(await rows("SELECT id FROM tenants WHERE name = 'Bad Type Org'")).toHaveLength(0);
  });

  it('resolveTenantModules defaults all keys to true when settings.modules is absent (legacy tenant compatibility)', async () => {
    expect(resolveTenantModules(null)).toEqual(ALL_MODULES_ENABLED);
    expect(resolveTenantModules({})).toEqual(ALL_MODULES_ENABLED);
    expect(resolveTenantModules({ signupKey: 'k1' })).toEqual(ALL_MODULES_ENABLED);
    expect(resolveTenantModules({ modules: { donors: false, transfers: false } })).toEqual({
      donors: false,
      pledges: true,
      goods: true,
      loans: true,
      transfers: false,
      online_pay: true,
    });
    for (const k of MODULE_KEYS) {
      expect(typeof resolveTenantModules({})[k]).toBe('boolean');
    }

    // Also test resolveCtx on a legacy tenant row whose settings has no `modules`
    const legacyOwner = await mkUser();
    const tid = `t-legacy-${++n}`;
    const slug = `legacy-org-${n}`;
    await exec(
      'INSERT INTO tenants (id,slug,name,mobile,address,status,settings,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [tid, slug, 'Legacy Madrasa', '+8801700000099', 'Dhaka', 'active', JSON.stringify({ signupKey: 'old' }), legacyOwner.id, now, now],
    );
    await exec(
      'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      [`m-leg-${n}`, tid, legacyOwner.id, 'inst_admin', 'active', now, now],
    );
    const legacyCtx = (await resolveCtx(db, legacyOwner, slug))!;
    expect(legacyCtx.tenant.type).toBe('madrasah');
    expect(legacyCtx.tenant.modules).toEqual(ALL_MODULES_ENABLED);
  });
});

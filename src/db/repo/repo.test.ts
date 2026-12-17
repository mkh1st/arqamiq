/**
 * Request context + tenant-scoped repo. Real libSQL file, all migrations and triggers.
 * Covers: who counts as a member, never trusting sessions.active_tenant_id, tenant isolation on every path
 * the repo exposes, suspended tenants (read yes, write no), atomic writes through withWrite, and a structural
 * check that every tenant-owned table is registered.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { eq, getTableColumns, getTableName, is, or, sql } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/libsql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import * as schema from '@/db/schema';
import {
  createTenantDb,
  ensureSystemGoodsUnits,
  EXEMPT_TABLES,
  listGoodsUnits,
  requireGoodsUnit,
  requireGoodsUnitInTx,
  resolveCtx,
  SYSTEM_GOODS_UNITS,
  tables,
  TenantError,
  type Ctx,
  type CtxUser,
} from '@/db/repo';

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle<typeof schema>>;
const now = Date.now();
let n = 0;

const exec = (sqlText: string, args: unknown[] = []) => client.execute({ sql: sqlText, args: args as never });
const rows = async (sqlText: string, args: unknown[] = []) => (await exec(sqlText, args)).rows as unknown as Record<string, unknown>[];

async function mkUser(id: string, o: { active?: number; superAdmin?: number } = {}): Promise<CtxUser> {
  await exec('INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', [id, `User ${id}`, `${id}@x.com`, o.superAdmin ?? 0, o.active ?? 1, now, now]);
  return { id, name: `User ${id}`, mobile: null, email: `${id}@x.com`, locale: 'bn' };
}
async function mkTenant(id: string, slug: string, status = 'active', creator = 'u-owner') {
  await exec('INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', [id, slug, `Tenant ${slug}`, '+8801700000000', 'Dhaka', status, creator, now, now]);
}
async function mkMember(tenantId: string, userId: string, role = 'inst_admin', status = 'active') {
  await exec('INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', [`m-${tenantId}-${userId}`, tenantId, userId, role, status, now, now]);
}
async function mkFund(id: string, tenantId: string, code: string) {
  await exec('INSERT INTO funds (id,tenant_id,code,name,is_restricted,created_at,updated_at) VALUES (?,?,?,?,0,?,?)', [id, tenantId, code, `Fund ${code}`, now, now]);
}

let alice: CtxUser; // member of A only
let bob: CtxUser; // member of B only
let ctxA: Ctx;
let ctxB: Ctx;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-repo-'));
  client = createClient({ url: `file:${path.join(dir, 'r.db').split(path.sep).join('/')}` });
  await migrateDb(client);
  db = drizzle(client, { schema });

  await mkUser('u-owner'); // creator referenced by tenants.created_by
  alice = await mkUser('u-alice');
  bob = await mkUser('u-bob');
  await mkTenant('tA', 'masjid-a');
  await mkTenant('tB', 'madrasa-b');
  await mkMember('tA', alice.id, 'cashier');
  await mkMember('tB', bob.id, 'inst_admin');
  await mkFund('fA1', 'tA', 'GF');
  await mkFund('fA2', 'tA', 'MF');
  await mkFund('fB1', 'tB', 'GF');
  await mkFund('fB2', 'tB', 'MF');
  ctxA = (await resolveCtx(db, alice, 'masjid-a'))!;
  ctxB = (await resolveCtx(db, bob, 'madrasa-b'))!;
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

const tdb = (ctx: Ctx, c: Client = client) => createTenantDb(ctx, { db, client: c });

describe('transaction-time tenant authorization', () => {
  it.each(['suspension', 'disabled membership', 'changed role', 'deactivated user'] as const)(
    'does not invoke the writer after %s',
    async (change) => {
      const id = `write-state-${++n}`;
      const user = await mkUser(id);
      await mkTenant(id, id);
      await mkMember(id, user.id, 'cashier');
      const ctx = (await resolveCtx(db, user, id))!;
      const repo = tdb(ctx);
      const stateChange = {
        suspension: "UPDATE tenants SET status = 'suspended' WHERE id = ?",
        'disabled membership': "UPDATE memberships SET status = 'disabled' WHERE tenant_id = ?",
        'changed role': "UPDATE memberships SET role = 'collector' WHERE tenant_id = ?",
        'deactivated user': 'UPDATE users SET is_active = 0 WHERE id = ?',
      };
      await exec(stateChange[change], [id]);
      await expect(repo.write(async () => undefined)).rejects.toMatchObject({
        code: change === 'suspension' ? 'TENANT_SUSPENDED' : 'FORBIDDEN_FIELD',
      });
    },
  );
});

describe('resolveCtx: who is a member of the tenant in the URL', () => {
  it('resolves tenant, membership and role for an active member', async () => {
    expect(ctxA).toMatchObject({
      tenant: { id: 'tA', slug: 'masjid-a', status: 'active' },
      membership: { id: 'm-tA-u-alice', status: 'active' },
      role: 'cashier',
      writable: true,
      impersonation: null,
    });
    expect(ctxA.user.id).toBe(alice.id);
    expect(ctxA.actor.id).toBe(alice.id); // the real human equals the effective user outside impersonation
  });

  it('a member of A asking for B gets null, exactly like a slug that does not exist (no existence oracle)', async () => {
    expect(await resolveCtx(db, alice, 'madrasa-b')).toBeNull();
    expect(await resolveCtx(db, alice, 'no-such-tenant')).toBeNull();
  });

  it('invited, disabled and removed memberships do not count', async () => {
    const u = await mkUser(`u-m${++n}`);
    await mkTenant(`tS${n}`, `status-${n}`);
    for (const status of ['invited', 'disabled'] as const) {
      await exec('DELETE FROM memberships WHERE tenant_id = ? AND user_id = ?', [`tS${n}`, u.id]);
      await mkMember(`tS${n}`, u.id, 'cashier', status);
      expect(await resolveCtx(db, u, `status-${n}`), status).toBeNull();
    }
    await exec('DELETE FROM memberships WHERE tenant_id = ? AND user_id = ?', [`tS${n}`, u.id]);
    expect(await resolveCtx(db, u, `status-${n}`), 'no membership row').toBeNull();
  });

  it('a deactivated user resolves to nothing even with an active membership', async () => {
    const u = await mkUser(`u-off${++n}`, { active: 0 });
    await mkTenant(`tOff${n}`, `off-${n}`);
    await mkMember(`tOff${n}`, u.id);
    expect(await resolveCtx(db, u, `off-${n}`)).toBeNull();
  });

  it('a Super Admin who is not a member gets nothing: platform access lives in the admin console, not here', async () => {
    const sa = await mkUser(`u-sa${++n}`, { superAdmin: 1 });
    expect(await resolveCtx(db, sa, 'masjid-a')).toBeNull();
  });

  it('never trusts sessions.active_tenant_id: pointing a session at tenant B grants nothing', async () => {
    await exec('INSERT INTO sessions (id,user_id,token,expires_at,active_tenant_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', ['s-forged', alice.id, 'tok-forged', now + 1e9, 'tB', now, now]);
    expect(await resolveCtx(db, alice, 'madrasa-b')).toBeNull();
    expect((await resolveCtx(db, alice, 'masjid-a'))!.tenant.id).toBe('tA');
  });

  it.each([
    ['uppercase', 'Masjid-A'],
    ['space', 'masjid a'],
    ['sql quote', "masjid-a' OR '1'='1"],
    ['semicolon', 'masjid-a;DROP TABLE tenants'],
    ['path', '../masjid-a'],
    ['unicode', 'মসজিদ'],
    ['empty', ''],
    ['too long', 'a'.repeat(65)],
    ['newline', 'masjid-a\n'],
  ])('rejects a malformed slug WITHOUT touching the database (%s)', async (_label, slug) => {
    // a database that explodes on any use: the format check must answer before any query is built
    const poisoned = new Proxy({}, { get: () => { throw new Error('the database was touched'); } }) as Parameters<typeof resolveCtx>[0];
    expect(await resolveCtx(poisoned, alice, slug)).toBeNull();
    expect(await resolveCtx(db, alice, slug)).toBeNull(); // and the real database agrees
  });

  it('a suspended tenant still resolves (reads allowed) but is not writable', async () => {
    const u = await mkUser(`u-susp${++n}`);
    await mkTenant(`tSusp${n}`, `susp-${n}`, 'suspended');
    await mkMember(`tSusp${n}`, u.id);
    const ctx = await resolveCtx(db, u, `susp-${n}`);
    expect(ctx).toMatchObject({ tenant: { status: 'suspended' }, writable: false });
  });

  it('the context is frozen: a handler cannot swap its tenant or role mid-request', async () => {
    expect(Object.isFrozen(ctxA)).toBe(true);
    expect(Object.isFrozen(ctxA.tenant)).toBe(true);
    expect(() => {
      (ctxA.tenant as { id: string }).id = 'tB';
    }).toThrow();
  });
});

describe('tenantDb: isolation (tenant B can never read or write tenant A rows)', () => {
  it('exposes exactly the intended surface: no raw db, no client, no execute, no delete', () => {
    const t = tdb(ctxA);
    expect(Object.keys(t).sort()).toEqual(['get', 'institutionProfile', 'listAudit', 'listAuditActions', 'listDonorEntries', 'listFeedback', 'listTenantMembers', 'lockedFundIds', 'require', 'select', 'tenantId', 'tenantMeta', 'write']);
    expect('delete' in t).toBe(false);
    expect('db' in t || 'client' in t || 'execute' in t || 'transaction' in t).toBe(false);
  });

  it('select returns only the caller tenant rows', async () => {
    const a = await tdb(ctxA).select(tables.funds);
    expect(a.map((f) => f.id).sort()).toEqual(['fA1', 'fA2']);
    expect((await tdb(ctxB).select(tables.funds)).map((f) => f.id).sort()).toEqual(['fB1', 'fB2']);
  });

  it('an extra WHERE can only narrow, never widen: OR 1=1 and naming the other tenant leak nothing', async () => {
    const t = tdb(ctxA);
    expect((await t.select(tables.funds, sql`1 = 1 OR 1 = 1`)).map((f) => f.id).sort()).toEqual(['fA1', 'fA2']);
    expect((await t.select(tables.funds, or(eq(tables.funds.tenantId, 'tB'), sql`1 = 1`))).map((f) => f.id).sort()).toEqual(['fA1', 'fA2']);
    expect(await t.select(tables.funds, eq(tables.funds.tenantId, 'tB'))).toEqual([]);
    expect((await t.select(tables.funds, eq(tables.funds.code, 'GF'))).map((f) => f.id)).toEqual(['fA1']);
  });

  it('get by id: own row yes, another tenant row null (same as a missing id)', async () => {
    const t = tdb(ctxA);
    expect((await t.get(tables.funds, 'fA1'))?.code).toBe('GF');
    expect(await t.get(tables.funds, 'fB1')).toBeNull();
    expect(await t.get(tables.funds, 'does-not-exist')).toBeNull();
  });

  it('require(): the guard for client-sent ids. Foreign keys do not prove tenancy, so every id from a request goes through it', async () => {
    const t = tdb(ctxA);
    expect((await t.require(tables.funds, 'fA2')).id).toBe('fA2');
    await expect(t.require(tables.funds, 'fB2')).rejects.toMatchObject({ name: 'TenantError', code: 'NOT_FOUND' });
    await expect(t.require(tables.funds, 'nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('insert always stamps the caller tenant, even if the values try to name another one', async () => {
    const forged = { tenantId: 'tB', code: `X${++n}`, name: 'Forged', isRestricted: false } as never;
    const row = await tdb(ctxA).write((w) => w.insert(tables.funds, forged));
    expect(row.tenantId).toBe('tA');
    expect((await rows('SELECT tenant_id FROM funds WHERE id = ?', [row.id]))[0]!.tenant_id).toBe('tA');
    expect(row.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/); // ULID generated by the schema
  });

  it('update: own row yes, another tenant row returns null and stays untouched', async () => {
    const before = (await rows("SELECT name FROM funds WHERE id = 'fB1'"))[0]!.name;
    const hit = await tdb(ctxA).write((w) => w.update(tables.funds, 'fB1', { name: 'HACKED' }));
    expect(hit).toBeNull();
    expect((await rows("SELECT name FROM funds WHERE id = 'fB1'"))[0]!.name).toBe(before);
    const own = await tdb(ctxA).write((w) => w.update(tables.funds, 'fA1', { name: 'General fund' }));
    expect(own?.name).toBe('General fund');
  });

  it('update cannot move a row to another tenant or change its id', async () => {
    await expect(tdb(ctxA).write((w) => w.update(tables.funds, 'fA1', { tenantId: 'tB' } as never))).rejects.toMatchObject({ code: 'FORBIDDEN_FIELD' });
    await expect(tdb(ctxA).write((w) => w.update(tables.funds, 'fA1', { id: 'zzz' } as never))).rejects.toMatchObject({ code: 'FORBIDDEN_FIELD' });
    expect((await rows("SELECT tenant_id FROM funds WHERE id = 'fA1'"))[0]!.tenant_id).toBe('tA');
  });

  it('reads inside write() are scoped too', async () => {
    const seen = await tdb(ctxA).write(async (w) => ({
      all: (await w.select(tables.funds)).map((f) => f.id).sort(),
      other: await w.get(tables.funds, 'fB1'),
    }));
    expect(seen.all.every((id) => !id.startsWith('fB'))).toBe(true);
    expect(seen.other).toBeNull();
  });

  it('write() is atomic: a failure on the second insert undoes the first', async () => {
    const code = `ATOM${++n}`;
    await expect(
      tdb(ctxA).write(async (w) => {
        await w.insert(tables.funds, { code, name: 'first', isRestricted: false } as never);
        await w.insert(tables.funds, { code, name: 'duplicate code in the same tenant', isRestricted: false } as never);
      }),
    ).rejects.toThrow();
    expect(await rows('SELECT id FROM funds WHERE code = ?', [code])).toHaveLength(0);
  });

  it('the same code in two tenants is fine: uniqueness is per tenant', async () => {
    const code = `SAME${++n}`;
    await tdb(ctxA).write((w) => w.insert(tables.funds, { code, name: 'a', isRestricted: false } as never));
    await tdb(ctxB).write((w) => w.insert(tables.funds, { code, name: 'b', isRestricted: false } as never));
    expect(await rows('SELECT tenant_id FROM funds WHERE code = ? ORDER BY tenant_id', [code])).toEqual([{ tenant_id: 'tA' }, { tenant_id: 'tB' }]);
  });
});

describe('ledger-owned tables are read-only through tenantDb (AGENT_SKILLS rule 1: only src/server/ledger writes money)', () => {
  const ledgerOwned = ['journalEntries', 'journalLines', 'ledgerAccounts', 'receipts', 'receiptSequences', 'pledgeAllocations', 'interfundTransfers', 'inventoryItems', 'inventoryMovements', 'periodLocks', 'paymentIntents', 'impersonationSessions', 'loans'] as const;

  it.each(ledgerOwned)('%s: insert and update are refused, reads still work', async (name) => {
    const t = tdb(ctxA);
    const table = tables[name];
    await expect(t.write((w) => w.insert(table as never, {} as never))).rejects.toMatchObject({ name: 'TenantError', code: 'LEDGER_ONLY' });
    await expect(t.write((w) => w.update(table as never, 'x', {} as never))).rejects.toMatchObject({ code: 'LEDGER_ONLY' });
    await expect(t.select(table as never)).resolves.toBeDefined();
  });

  it('the ledger module opts in explicitly (ledgerWriter); nothing else can', async () => {
    const t = createTenantDb(ctxA, { db, client }, { ledgerWriter: true });
    const err = await t.write((w) => w.insert(tables.journalEntries as never, {} as never)).catch((e: unknown) => e);
    // it fails on the missing columns (the database refuses), not on the ledger guard
    expect((err as { code?: string }).code).not.toBe('LEDGER_ONLY');
  });

  it('ordinary master data stays writable (funds, heads, donors, pledges, memberships...)', async () => {
    const row = await tdb(ctxA).write((w) => w.insert(tables.funds, { code: `OK${++n}`, name: 'x', isRestricted: false } as never));
    expect(row.tenantId).toBe('tA');
  });

  it('ensureLedgerAccount and nextReceiptSeq are refused for non-ledger callers (LEDGER_ONLY)', async () => {
    const t = tdb(ctxA);
    await expect(
      t.write((w) => w.ensureLedgerAccount({ fundId: 'fA1', type: 'asset_cash', headId: null, paymentMethodId: null, key: 'fA1:asset_cash:-', name: 'GF Cash' })),
    ).rejects.toMatchObject({ name: 'TenantError', code: 'LEDGER_ONLY' });
    await expect(t.write((w) => w.nextReceiptSeq(2026))).rejects.toMatchObject({ name: 'TenantError', code: 'LEDGER_ONLY' });
  });

  it('ledgerWriter: ensureLedgerAccount is idempotent and isolated per tenant', async () => {
    const tA = createTenantDb(ctxA, { db, client }, { ledgerWriter: true });
    const tB = createTenantDb(ctxB, { db, client }, { ledgerWriter: true });
    const specA = { fundId: 'fA1', type: 'asset_cash' as const, headId: null, paymentMethodId: null, key: 'fA1:asset_cash:-', name: 'GF Cash A' };
    const a1 = await tA.write((w) => w.ensureLedgerAccount(specA));
    const a2 = await tA.write((w) => w.ensureLedgerAccount(specA));
    expect(a1.id).toBe(a2.id);
    expect(a1.tenantId).toBe('tA');

    // Tenant B gets its own account even with the same key string; Tenant A cannot see it via tenantDb
    const b1 = await tB.write((w) => w.ensureLedgerAccount({ ...specA, fundId: 'fB1', name: 'GF Cash B' }));
    expect(b1.tenantId).toBe('tB');
    expect(b1.id).not.toBe(a1.id);
    expect(await tA.get(tables.ledgerAccounts, b1.id)).toBeNull();
  });

  it('ledgerWriter: nextReceiptSeq is gapless across years per tenant, rolls back on throw, and isolates tenants', async () => {
    const tA = createTenantDb(ctxA, { db, client }, { ledgerWriter: true });
    const tB = createTenantDb(ctxB, { db, client }, { ledgerWriter: true });
    expect(await tA.write((w) => w.nextReceiptSeq(2026))).toBe(1);
    expect(await tA.write((w) => w.nextReceiptSeq(2026))).toBe(2);
    expect(await tA.write((w) => w.nextReceiptSeq(2027))).toBe(3);
    expect(await tB.write((w) => w.nextReceiptSeq(2026))).toBe(1);

    await expect(
      tA.write(async (w) => {
        expect(await w.nextReceiptSeq(2026)).toBe(4);
        throw new Error('rollback sequence');
      }),
    ).rejects.toThrow('rollback sequence');

    // No gap left after rollback
    expect(await tA.write((w) => w.nextReceiptSeq(2026))).toBe(4);
  });

  it('tenantMeta returns fresh status, receiptPrefix and frozen settings inside write()', async () => {
    await exec(`UPDATE tenants SET receipt_prefix = 'MA', settings = '{"backdateDays":5}' WHERE id = 'tA'`);
    const meta = await tdb(ctxA).write((w) => w.tenantMeta());
    expect(meta).toEqual({ status: 'active', receiptPrefix: 'MA', settings: { backdateDays: 5 } });
    expect(Object.isFrozen(meta.settings)).toBe(true);
  });
});

describe('tenantDb.write goes through withWrite (D14)', () => {
  it('opens exactly one write transaction and turns recursive_triggers ON inside it', async () => {
    const executed: string[] = [];
    let opened = 0;
    const spy = new Proxy(client, {
      get(target, prop) {
        if (prop === 'transaction') {
          return async (mode: never) => {
            opened++;
            const tx = await target.transaction(mode);
            return new Proxy(tx, {
              get(t, p) {
                if (p === 'execute') return (stmt: { sql?: string } | string) => (executed.push(typeof stmt === 'string' ? stmt : (stmt.sql ?? '')), t.execute(stmt as never));
                const v = (t as never)[p as never] as unknown;
                return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
              },
            });
          };
        }
        const v = (target as never)[prop as never] as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    }) as Client;
    await tdb(ctxA, spy).write((w) => w.select(tables.funds));
    expect(opened).toBe(1);
    expect(executed.some((s) => /PRAGMA recursive_triggers\s*=\s*ON/i.test(s))).toBe(true);
    expect(executed.some((s) => /PRAGMA foreign_keys\s*=\s*ON/i.test(s))).toBe(true);
  });
});

describe('suspended tenant: reads yes, writes no (fail closed)', () => {
  let ctxS: Ctx;
  beforeAll(async () => {
    const u = await mkUser('u-susp-w');
    await mkTenant('tSW', 'susp-write', 'suspended');
    await mkMember('tSW', u.id, 'inst_admin');
    await mkFund('fSW', 'tSW', 'GF');
    ctxS = (await resolveCtx(db, u, 'susp-write'))!;
  });

  it('can read', async () => {
    expect((await tdb(ctxS).select(tables.funds)).map((f) => f.id)).toEqual(['fSW']);
    expect((await tdb(ctxS).get(tables.funds, 'fSW'))?.code).toBe('GF');
  });

  it('cannot write, and nothing is written', async () => {
    await expect(tdb(ctxS).write((w) => w.insert(tables.funds, { code: 'NEW', name: 'x', isRestricted: false } as never))).rejects.toMatchObject({
      name: 'TenantError',
      code: 'TENANT_SUSPENDED',
    });
    await expect(tdb(ctxS).write((w) => w.update(tables.funds, 'fSW', { name: 'renamed' }))).rejects.toBeInstanceOf(TenantError);
    const ledgerS = createTenantDb(ctxS, { db, client }, { ledgerWriter: true });
    await expect(
      ledgerS.write((w) => w.ensureLedgerAccount({ fundId: 'fSW', type: 'asset_cash', headId: null, paymentMethodId: null, key: 'fSW:asset_cash:-', name: 'Cash' })),
    ).rejects.toMatchObject({ code: 'TENANT_SUSPENDED' });
    await expect(ledgerS.write((w) => w.nextReceiptSeq(2026))).rejects.toMatchObject({ code: 'TENANT_SUSPENDED' });
    expect((await rows("SELECT name, (SELECT COUNT(*) FROM funds WHERE tenant_id='tSW') c FROM funds WHERE id='fSW'"))[0]).toMatchObject({ name: 'Fund GF', c: 1 });
  });

  it('a hand-built context cannot lift the restriction: the check reads the flag, and the context is frozen', async () => {
    expect(() => {
      (ctxS as { writable: boolean }).writable = true;
    }).toThrow();
  });
});

describe('structural: every tenant-owned table is registered (a new table cannot be forgotten)', () => {
  const all = Object.entries(schema).filter(([, v]) => is(v, SQLiteTable)) as [string, SQLiteTable][];
  const withTenantCol = all.filter(([, t]) => 'tenantId' in getTableColumns(t));

  it('registers every table whose tenant_id is NOT NULL', () => {
    const missing = withTenantCol
      .filter(([, t]) => (getTableColumns(t) as Record<string, { notNull: boolean }>).tenantId!.notNull)
      .filter(([, t]) => !Object.values(tables).includes(t as never))
      .map(([name]) => name);
    expect(missing, `tenant tables missing from the repo registry (add them to tables.ts): ${missing.join(', ')}`).toEqual([]);
  });

  it('registers no table without a mandatory tenant_id', () => {
    for (const [name, t] of Object.entries(tables)) {
      const col = (getTableColumns(t as SQLiteTable) as Record<string, { notNull: boolean }>).tenantId;
      expect(col, `${name} has no tenantId column`).toBeDefined();
      expect(col!.notNull, `${name}.tenantId must be NOT NULL`).toBe(true);
    }
  });

  it('every table with a NULLABLE tenant_id is explicitly exempt, with a written reason', () => {
    const nullable = withTenantCol
      .filter(([, t]) => !(getTableColumns(t) as Record<string, { notNull: boolean }>).tenantId!.notNull)
      .map(([name]) => name)
      .sort();
    expect(Object.keys(EXEMPT_TABLES).sort()).toEqual(nullable);
    for (const [name, reason] of Object.entries(EXEMPT_TABLES)) expect(reason.length, name).toBeGreaterThan(20);
  });

  it('lists the tables it covers (33 today)', () => {
    expect(Object.keys(tables)).toHaveLength(33);
    expect(getTableName(tables.receiptBookLinks)).toBe('receipt_book_links');
    expect(getTableName(tables.funds)).toBe('funds');
    expect(getTableName(tables.rolePermissions)).toBe('role_permissions');
  });
});

describe('lockedFundIds and syncHeadFunds (tenant-scoped settings helpers)', () => {
  it('lockedFundIds returns only funds of THIS tenant with journal lines or pending transfers', async () => {
    await exec(
      `INSERT INTO heads (id,tenant_id,kind,code,name,scope,is_system,is_active,sort_order,created_at,updated_at) VALUES ('hA1','tA','income','DON','Don','global',0,1,0,${now},${now})`,
    );
    await exec(
      `INSERT INTO heads (id,tenant_id,kind,code,name,scope,is_system,is_active,sort_order,created_at,updated_at) VALUES ('hB1','tB','income','DON','Don','global',0,1,0,${now},${now})`,
    );
    const lA = createTenantDb(ctxA, { db, client }, { ledgerWriter: true });
    const lB = createTenantDb(ctxB, { db, client }, { ledgerWriter: true });
    const laA1 = await lA.write((w) => w.ensureLedgerAccount({ fundId: 'fA1', type: 'asset_cash', headId: null, paymentMethodId: null, key: 'fA1:asset_cash:-', name: 'Cash' }));
    const laA2 = await lA.write((w) => w.ensureLedgerAccount({ fundId: 'fA2', type: 'asset_cash', headId: null, paymentMethodId: null, key: 'fA2:asset_cash:-', name: 'Cash' }));
    const laB1 = await lB.write((w) => w.ensureLedgerAccount({ fundId: 'fB1', type: 'asset_cash', headId: null, paymentMethodId: null, key: 'fB1:asset_cash:-', name: 'Cash' }));
    await exec(
      `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,head_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at) VALUES ('jeA1','tA','income','draft','2026-11-27',2026,'fA1','hA1',100,0,'kA1','u-alice','u-alice',${now})`,
    );
    await exec(
      `INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES ('jlA1','tA','jeA1',1,'${laA1.id}','fA1',NULL,100,0)`,
    );
    await exec(
      `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,head_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at) VALUES ('jeB1','tB','income','draft','2026-11-27',2026,'fB1','hB1',100,0,'kB1','u-bob','u-bob',${now})`,
    );
    await exec(
      `INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES ('jlB1','tB','jeB1',1,'${laB1.id}','fB1',NULL,100,0)`,
    );
    await exec(
      `INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,tamleek_note,status,requested_by,created_at) VALUES ('iftA1','tA','fA2','fA1','${laA2.id}','${laA1.id}',500,'Rebalance funds','Tamleek transfer proof note','pending_approval','u-alice',${now})`,
    );

    expect((await tdb(ctxA).lockedFundIds()).sort()).toEqual(['fA1', 'fA2']);
    expect(await tdb(ctxB).lockedFundIds()).toEqual(['fB1']);
  });

  it('syncHeadFunds replaces only THIS tenant head_funds rows and leaves other tenants untouched', async () => {
    await tdb(ctxA).write((w) => w.syncHeadFunds('hA1', ['fA1', 'fA2', 'fA1']));
    await tdb(ctxB).write((w) => w.syncHeadFunds('hB1', ['fB1']));
    expect((await rows("SELECT fund_id FROM head_funds WHERE tenant_id='tA' AND head_id='hA1' ORDER BY fund_id"))).toEqual([
      { fund_id: 'fA1' },
      { fund_id: 'fA2' },
    ]);

    // Clearing or updating A never touches B
    await tdb(ctxA).write((w) => w.syncHeadFunds('hA1', ['fA2']));
    expect((await rows("SELECT fund_id FROM head_funds WHERE tenant_id='tA' AND head_id='hA1'"))).toEqual([{ fund_id: 'fA2' }]);
    expect((await rows("SELECT fund_id FROM head_funds WHERE tenant_id='tB' AND head_id='hB1'"))).toEqual([{ fund_id: 'fB1' }]);

    await tdb(ctxA).write((w) => w.syncHeadFunds('hA1', []));
    expect((await rows("SELECT fund_id FROM head_funds WHERE tenant_id='tA' AND head_id='hA1'"))).toEqual([]);
    expect((await rows("SELECT fund_id FROM head_funds WHERE tenant_id='tB' AND head_id='hB1'"))).toEqual([{ fund_id: 'fB1' }]);
  });

  it('listTenantMembers and syncMemberHeadScopes stay strictly tenant-scoped', async () => {
    const uPhone = 'u-phone-m';
    await exec(
      'INSERT INTO users (id,name,email,mobile,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,?,0,1,?,?)',
      [uPhone, 'Phone Member', '+8801711111111@phone.arqamiq.app', '+8801711111111', now, now],
    );
    await exec(
      'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      ['m-tA-phone', 'tA', uPhone, 'collector', 'active', now, now],
    );

    const membersA = await tdb(ctxA).listTenantMembers();
    expect(membersA.some((m) => m.userId === 'u-bob')).toBe(false);
    const phoneRow = membersA.find((m) => m.userId === uPhone);
    expect(phoneRow).toMatchObject({ mobile: '+8801711111111', email: null, role: 'collector' });

    await tdb(ctxA).write((w) => w.syncMemberHeadScopes('m-tA-phone', ['hA1', 'hA1']));
    expect((await rows("SELECT head_id FROM member_head_scopes WHERE tenant_id='tA' AND membership_id='m-tA-phone'"))).toEqual([
      { head_id: 'hA1' },
    ]);

    await tdb(ctxA).write((w) => w.syncMemberHeadScopes('m-tA-phone', []));
    expect((await rows("SELECT head_id FROM member_head_scopes WHERE tenant_id='tA' AND membership_id='m-tA-phone'"))).toEqual([]);
  });

  it('deletePeriodLock is ledgerWriter-only and tenant-scoped; updateTenantSettings merges settings for THIS tenant only', async () => {
    await exec("INSERT INTO period_locks (tenant_id,period,locked_by,locked_at) VALUES ('tA','2026-10','u-alice',?),('tB','2026-10','u-bob',?)", [now, now]);

    // Non-ledger caller refused
    await expect(tdb(ctxA).write((w) => w.deletePeriodLock('2026-10'))).rejects.toMatchObject({ code: 'LEDGER_ONLY' });

    // Ledger caller deletes only tA's lock, leaving tB intact
    const lA = createTenantDb(ctxA, { db, client }, { ledgerWriter: true });
    expect(await lA.write((w) => w.deletePeriodLock('2026-10'))).toBe(true);
    expect(await lA.write((w) => w.deletePeriodLock('2026-10'))).toBe(false);
    expect((await rows("SELECT period FROM period_locks WHERE tenant_id='tB'"))).toEqual([{ period: '2026-10' }]);

    // updateTenantSettings merges keys and stays tenant-scoped
    await tdb(ctxA).write((w) => w.updateTenantSettings({ backdateDays: 14 }));
    await tdb(ctxA).write((w) => w.updateTenantSettings({ voucherRequiredAbove: 200_000 }));
    const metaA = await tdb(ctxA).tenantMeta();
    const metaB = await tdb(ctxB).tenantMeta();
    expect(metaA.settings).toMatchObject({ backdateDays: 14, voucherRequiredAbove: 200_000 });
    expect(metaB.settings).toEqual({});
  });
});

describe('goods_units (EXEMPT_TABLES): system units + strict cross-tenant custom unit isolation', () => {
  it('ensureSystemGoodsUnits is idempotent and listGoodsUnits/requireGoodsUnit isolate custom units per tenant', async () => {
    await ensureSystemGoodsUnits(db);
    await ensureSystemGoodsUnits(db);

    const sysRows = await rows('SELECT code FROM goods_units WHERE tenant_id IS NULL');
    expect(sysRows).toHaveLength(SYSTEM_GOODS_UNITS.length);

    await exec(
      "INSERT INTO goods_units (id, tenant_id, code, name, name_bn) VALUES ('gu-custom-a', 'tA', 'carton', 'Carton', 'কার্টন'), ('gu-custom-b', 'tB', 'drum', 'Drum', 'ড্রাম')",
    );

    const unitsA = await listGoodsUnits(ctxA, { db });
    const unitsB = await listGoodsUnits(ctxB, { db });

    expect(unitsA.some((u) => u.id === 'gu-custom-a')).toBe(true);
    expect(unitsA.some((u) => u.id === 'gu-custom-b')).toBe(false);
    expect(unitsA.filter((u) => u.tenantId === null).map((u) => u.code)).toEqual(SYSTEM_GOODS_UNITS.map((u) => u.code));

    expect(unitsB.some((u) => u.id === 'gu-custom-b')).toBe(true);
    expect(unitsB.some((u) => u.id === 'gu-custom-a')).toBe(false);
    expect(unitsB.filter((u) => u.tenantId === null)).toHaveLength(SYSTEM_GOODS_UNITS.length);

    expect((await requireGoodsUnit(ctxA, { db }, 'sys-unit-kg')).code).toBe('kg');
    expect((await requireGoodsUnit(ctxA, { db }, 'gu-custom-a')).code).toBe('carton');
    await expect(requireGoodsUnit(ctxA, { db }, 'gu-custom-b')).rejects.toMatchObject({
      name: 'TenantError',
      code: 'NOT_FOUND',
    });
    await expect(requireGoodsUnitInTx(db, 'tA', 'gu-custom-b')).rejects.toMatchObject({
      name: 'TenantError',
      code: 'NOT_FOUND',
    });
    await expect(requireGoodsUnit(ctxA, { db }, 'no-such-unit')).rejects.toMatchObject({
      name: 'TenantError',
      code: 'NOT_FOUND',
    });
  });
});

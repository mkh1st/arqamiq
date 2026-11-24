/**
 * The lint rules ARE a security control (db access only through the repo, writes only through withWrite,
 * no INSERT OR REPLACE). This test lints virtual files with the project's real ESLint config so a future
 * config edit cannot silently weaken them.
 */
import path from 'node:path';
import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// The first ESLint run loads the whole flat config (several seconds).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let eslint: ESLint;
beforeAll(() => {
  eslint = new ESLint({ cwd: process.cwd() });
});

async function rules(file: string, code: string): Promise<string[]> {
  const [res] = await eslint.lintText(code, { filePath: path.resolve(file) });
  return res!.messages.filter((m) => m.severity === 2).map((m) => m.ruleId ?? 'parse-error');
}

const APP = 'src/app/zz-probe.ts';
const LEDGER = 'src/server/ledger/zz-probe.ts';
const DB_OTHER = 'src/db/zz-other.ts';

describe('database imports: only through the repo entry point', () => {
  it('application code may import the repo entry point', async () => {
    expect(await rules(APP, "import { tenantDb } from '@/db/repo'; export const x = tenantDb;")).toEqual([]);
    expect(await rules(APP, "import { tables } from '../../db/repo'; export const x = tables;")).toEqual([]);
  });
  it.each([
    ["import { users } from '@/db/schema'; export const x = users;", 'schema'],
    ["import { withWrite } from '@/db/write'; export const x = withWrite;", 'withWrite'],
    ["import { migrateDb } from '../../db/migrate'; export const x = migrateDb;", 'relative migrate'],
    ["import { createTenantDb } from '@/db/repo/tenant-db'; export const x = createTenantDb;", 'deep import into the repo'],
    ["import { createClient } from '@libsql/client'; export const x = createClient;", 'driver'],
    ["import { drizzle } from 'drizzle-orm/libsql'; export const x = drizzle;", 'drizzle driver'],
    ["export const load = () => import('@/db/schema');", 'dynamic import'],
    ["export const load = async () => import('../../db/write');", 'dynamic relative import'],
  ])('application code may NOT: %s (%s)', async (code) => {
    const r = await rules(APP, code);
    expect(r.length, code).toBeGreaterThan(0);
  });
  it('the ledger and auth zones may import the db layer', async () => {
    expect(await rules(LEDGER, "import { createClient } from '@libsql/client'; export const x = createClient;")).toEqual([]);
    expect(await rules('src/server/tenants/zz-probe.ts', "import { withWrite } from '@/db/write'; export const x = withWrite;")).toEqual([]);
    expect(await rules('src/server/auth/zz-probe.ts', "import { users } from '@/db/schema'; export const x = users;")).toEqual([]);
  });
});

describe('write transactions: only src/db/pragmas.ts and src/db/write.ts may open one (D14)', () => {
  const T = 'type T = { transaction(a?: unknown): unknown; batch(a?: unknown): unknown };';
  const bad = [
    `${T} export const a = (db: T) => db.transaction(async () => {});`,
    `${T} export const b = (client: T) => client.transaction('write');`,
    `${T} export const c = (client: T) => client.batch([]);`,
  ];
  it.each(bad)('forbidden in application code: %s', async (code) => {
    expect((await rules(APP, code)).length).toBeGreaterThan(0);
  });
  it.each(bad)('forbidden in the ledger zone too: %s', async (code) => {
    expect((await rules(LEDGER, code)).length).toBeGreaterThan(0);
  });
  it.each(bad)('forbidden in other src/db files: %s', async (code) => {
    expect((await rules(DB_OTHER, code)).length).toBeGreaterThan(0);
  });
  it.each(bad)('allowed ONLY in the two wrapper files: %s', async (code) => {
    expect(await rules('src/db/pragmas.ts', code)).toEqual([]);
    expect(await rules('src/db/write.ts', code)).toEqual([]);
  });
});

describe('INSERT OR REPLACE is forbidden everywhere in src/, including the db zones', () => {
  it.each([APP, LEDGER, DB_OTHER, 'src/server/auth/zz-probe.ts', 'src/server/tenants/zz-probe.ts', 'src/db/write.ts'])('%s', async (file) => {
    expect((await rules(file, "export const s = 'INSERT OR REPLACE INTO t VALUES (1)';")).length).toBeGreaterThan(0);
    expect((await rules(file, 'export const s = `replace into t values (1)`;')).length).toBeGreaterThan(0);
    expect(await rules(file, "export const s = 'INSERT INTO t VALUES (1) ON CONFLICT DO UPDATE SET a = 1';")).toEqual([]);
  });
});

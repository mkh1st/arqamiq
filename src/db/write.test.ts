/**
 * withWrite: the ONLY way application code opens a write transaction (decision D14).
 * Real libSQL file + all migrations and triggers.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from './migrate';
import { beginWrite } from './pragmas';
import { withWrite } from './write';

// Drizzle wraps database errors ("Failed query: ..."): the trigger name is in the cause chain.
const fullText = (e: unknown): string => (e instanceof Error ? `${e.message} ${fullText((e as { cause?: unknown }).cause)}` : String(e ?? ''));
const rejectsWith = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e, 'expected a rejection').not.toBeNull();
  expect(fullText(e)).toMatch(re);
};

let dir: string;
let client: Client;
let FILE: string;
const now = Date.now();
const count = async (table: string) => Number((await client.execute(`SELECT COUNT(*) c FROM ${table}`)).rows[0]!.c);

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-write-'));
  FILE = `file:${path.join(dir, 'w.db').split(path.sep).join('/')}`;
  client = createClient({ url: FILE });
  await migrateDb(client);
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

describe('withWrite', () => {
  it('opens a remote write transaction without sending the unsupported recursive trigger pragma', async () => {
    const tx = {
      execute: async (statement: string) => {
        if (statement !== 'PRAGMA foreign_keys = ON') throw new Error('SQL not allowed');
      },
      rollback: async () => {},
    };
    const remote = { protocol: 'wss', transaction: async () => tx } as unknown as Client;
    expect(await beginWrite(remote)).toBe(tx);
  });

  it('runs the callback inside a transaction with foreign_keys and recursive_triggers ON, and returns its value', async () => {
    const seen = await withWrite(client, async (db) => {
      const rt = await db.all(sql`PRAGMA recursive_triggers`);
      const fk = await db.all(sql`PRAGMA foreign_keys`);
      return { rt: Object.values(rt[0] as object)[0], fk: Object.values(fk[0] as object)[0] };
    });
    expect(seen).toEqual({ rt: 1, fk: 1 });
  });

  it('commits when the callback succeeds', async () => {
    const before = await count('audit_logs');
    await withWrite(client, async (db) => {
      await db.run(sql`INSERT INTO audit_logs (id,action,created_at) VALUES ('w-ok','x.commit',${now})`);
    });
    expect(await count('audit_logs')).toBe(before + 1);
  });

  it('rolls EVERYTHING back when the callback throws, and rethrows the same error', async () => {
    const before = await count('audit_logs');
    const boom = new Error('boom');
    await expect(
      withWrite(client, async (db) => {
        await db.run(sql`INSERT INTO audit_logs (id,action,created_at) VALUES ('w-1','x.a',${now})`);
        await db.run(sql`INSERT INTO audit_logs (id,action,created_at) VALUES ('w-2','x.b',${now})`);
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(await count('audit_logs')).toBe(before);
  });

  it('rolls back when a database trigger refuses a statement midway', async () => {
    const before = await count('audit_logs');
    await rejectsWith(
      withWrite(client, async (db) => {
        await db.run(sql`INSERT INTO audit_logs (id,action,created_at) VALUES ('w-3','x.c',${now})`);
        await db.run(sql`UPDATE audit_logs SET action = 'tampered' WHERE id = 'w-ok'`); // audit log is append-only
      }),
      /AUDIT_IMMUTABLE/,
    );
    expect(await count('audit_logs')).toBe(before);
  });

  it('INSERT OR REPLACE over an audit row fails inside withWrite (the whole reason for the wrapper)', async () => {
    await rejectsWith(
      withWrite(client, async (db) => {
        await db.run(sql`INSERT OR REPLACE INTO audit_logs (id,action,created_at) VALUES ('w-ok','forged',${now})`);
      }),
      /AUDIT_IMMUTABLE/,
    );
    expect(String((await client.execute("SELECT action FROM audit_logs WHERE id = 'w-ok'")).rows[0]!.action)).toBe('x.commit');
  });

  it('the same REPLACE through a plain connection is NOT blocked: this is why raw transactions are banned', async () => {
    const plain = createClient({ url: FILE });
    await plain.execute(`INSERT INTO audit_logs (id,action,created_at) VALUES ('w-plain','x.plain',${now})`);
    await plain.execute(`INSERT OR REPLACE INTO audit_logs (id,action,created_at) VALUES ('w-plain','forged',${now})`);
    expect(String((await plain.execute("SELECT action FROM audit_logs WHERE id = 'w-plain'")).rows[0]!.action)).toBe('forged');
    plain.close();
  });

  it('refuses a nested withWrite on the same client instead of deadlocking on its own queue', async () => {
    await rejectsWith(
      withWrite(client, async () => {
        await withWrite(client, async () => undefined);
      }),
      /nested/i,
    );
    // and the queue is still healthy afterwards
    await expect(withWrite(client, async () => 'still works')).resolves.toBe('still works');
  });

  it('does not leak a transaction or lock: many sequential and concurrent writes all succeed', async () => {
    const before = await count('audit_logs');
    await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        withWrite(client, async (db) => {
          await db.run(sql`INSERT INTO audit_logs (id,action,created_at) VALUES (${'w-c' + i},'x.concurrent',${now})`);
        }),
      ),
    );
    expect(await count('audit_logs')).toBe(before + 15);
    for (let i = 0; i < 5; i++) {
      await withWrite(client, async (db) => {
        await db.run(sql`INSERT INTO audit_logs (id,action,created_at) VALUES (${'w-s' + i},'x.seq',${now})`);
      });
    }
    expect(await count('audit_logs')).toBe(before + 20);
  });
});

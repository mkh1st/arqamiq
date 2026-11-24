/**
 * createDbClient: for LOCAL FILE databases only, a statement that hits SQLITE_BUSY (another process
 * is writing: a test, db:studio) waits and retries for a bounded time instead of failing at once.
 * Remote Turso is returned untouched (it queues writers on the server).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDb } from './migrate';
import { createDbClient } from './client';
import { withWrite } from './write';

let dir: string;
let url: string;
const now = Date.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const insert = (id: string) => ({ sql: 'INSERT INTO audit_logs (id,action,created_at) VALUES (?,?,?)', args: [id, 'x.busy', now] as never });

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aq-client-'));
  url = `file:${path.join(dir, 'c.db').split(path.sep).join('/')}`;
  const setup = createClient({ url });
  await setup.execute('PRAGMA journal_mode = WAL');
  await migrateDb(setup);
  setup.close();
}, 60_000);

afterAll(async () => {
  await sleep(200);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* temp dir */
  }
});

/** Holds the write lock on the file for `ms` from a separate connection (like another process would). */
async function holdWriteLock(ms: number): Promise<Client> {
  const other = createClient({ url });
  const tx = await other.transaction('write');
  void sleep(ms).then(() => tx.commit().finally(() => tx.close()));
  return other;
}

describe('createDbClient (local file)', () => {
  it('the RAW client fails at once while another connection holds the write lock (why the wrapper exists)', async () => {
    const other = await holdWriteLock(400);
    const raw = createClient({ url });
    await expect(raw.execute(insert('raw-1'))).rejects.toThrow(/locked|BUSY/i);
    raw.close();
    await sleep(500);
    other.close();
  });

  it('waits for the lock and then succeeds (execute)', async () => {
    const other = await holdWriteLock(400);
    const client = createDbClient({ url });
    const t0 = Date.now();
    await client.execute(insert('wrapped-1'));
    expect(Date.now() - t0, 'it really waited').toBeGreaterThanOrEqual(250);
    expect(Number((await client.execute("SELECT COUNT(*) c FROM audit_logs WHERE id = 'wrapped-1'")).rows[0]!.c)).toBe(1);
    client.close();
    other.close();
  });

  it('waits for the lock and then succeeds (a write transaction through withWrite)', async () => {
    const other = await holdWriteLock(400);
    const client = createDbClient({ url });
    await withWrite(client, async (db) => {
      await db.run(sql`INSERT INTO audit_logs (id,action,created_at) VALUES ('wrapped-2','x.busy',${now})`);
    });
    expect(Number((await client.execute("SELECT COUNT(*) c FROM audit_logs WHERE id = 'wrapped-2'")).rows[0]!.c)).toBe(1);
    client.close();
    other.close();
  });

  it('is bounded: if the lock is never released it gives up with the original BUSY error', async () => {
    const other = await holdWriteLock(2500);
    const client = createDbClient({ url, maxWaitMs: 300 });
    const t0 = Date.now();
    await expect(client.execute(insert('wrapped-3'))).rejects.toThrow(/locked|BUSY/i);
    expect(Date.now() - t0, 'did not hang').toBeLessThan(2000);
    client.close();
    await sleep(2600);
    other.close();
  });

  it('does not retry real errors: a constraint failure surfaces immediately and is not repeated', async () => {
    const client = createDbClient({ url });
    await client.execute(insert('dup-1'));
    const t0 = Date.now();
    await expect(client.execute(insert('dup-1'))).rejects.toThrow(/UNIQUE|constraint/i);
    expect(Date.now() - t0).toBeLessThan(500);
    client.close();
  });

  it('keeps working normally with no contention (reads, writes, transactions)', async () => {
    const client = createDbClient({ url });
    await client.execute(insert('plain-1'));
    expect(Number((await client.execute("SELECT COUNT(*) c FROM audit_logs WHERE id = 'plain-1'")).rows[0]!.c)).toBe(1);
    await withWrite(client, async (db) => {
      await db.run(sql`INSERT INTO audit_logs (id,action,created_at) VALUES ('plain-2','x.plain',${now})`);
    });
    expect(Number((await client.execute("SELECT COUNT(*) c FROM audit_logs WHERE id = 'plain-2'")).rows[0]!.c)).toBe(1);
    client.close();
  });
});

describe('createDbClient (remote)', () => {
  it('returns the real client untouched for a remote URL (no wrapper, no behaviour change)', () => {
    const c = createDbClient({ url: 'libsql://example-db.turso.io', authToken: 'token' });
    expect(c.protocol).not.toBe('file');
    c.close();
  });
});

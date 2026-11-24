import { AsyncLocalStorage } from 'node:async_hooks';
import type { Client } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { beginWrite } from './pragmas';
import * as schema from './schema';

export type Db = LibSQLDatabase<typeof schema>;

// Write transactions on one client run one after another. Turso serialises writers on the server; a local
// SQLite file does not (parallel BEGIN IMMEDIATE fails with SQLITE_BUSY), so the queue gives both the same behaviour.
const queues = new WeakMap<Client, Promise<void>>();
// Which client the current async call chain is already writing on, to catch accidental nesting.
const writing = new AsyncLocalStorage<Client>();

/**
 * The ONLY way application code opens a write transaction (decision D14).
 * It uses beginWrite(), so foreign_keys and recursive_triggers are ON inside it (otherwise
 * INSERT OR REPLACE bypasses every append-only guard), commits when the callback succeeds, and rolls
 * everything back when it throws. Lint forbids .transaction() / .batch() anywhere else in src/.
 * Do not use drizzle's own db.transaction(): it opens a connection where recursive_triggers is OFF.
 *
 * Not re-entrant: calling withWrite inside withWrite on the same client would wait for itself forever,
 * so it throws instead. Do all the work of one business action inside one callback.
 */
export async function withWrite<T>(client: Client, fn: (db: Db) => Promise<T>): Promise<T> {
  if (writing.getStore() === client) {
    throw new Error('nested withWrite on the same client is not allowed: run the whole business action in one callback');
  }
  const previous = queues.get(client) ?? Promise.resolve();
  let release!: () => void;
  queues.set(client, previous.then(() => new Promise<void>((resolve) => (release = resolve))));
  await previous;

  try {
    return await writing.run(client, async () => {
      const tx = await beginWrite(client);
      try {
        const result = await fn(drizzle(tx as unknown as Client, { schema }));
        await tx.commit();
        return result;
      } catch (e) {
        await tx.rollback().catch(() => undefined); // keep the original error
        throw e;
      } finally {
        tx.close();
      }
    });
  } finally {
    release();
  }
}

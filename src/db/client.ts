import { createClient, type Client } from '@libsql/client';

export interface DbClientOptions {
  url: string;
  authToken?: string;
  /** Longest a statement waits for a locked LOCAL file before giving up (default 5 s). */
  maxWaitMs?: number;
}

const isBusy = (e: unknown): boolean => {
  const text = e instanceof Error ? `${e.message} ${String((e as { code?: unknown }).code ?? '')} ${isBusy_cause(e)}` : String(e);
  return /SQLITE_BUSY|database is locked/i.test(text);
};
const isBusy_cause = (e: Error): string => {
  const c = (e as { cause?: unknown }).cause;
  return c instanceof Error ? `${c.message} ${String((c as { code?: unknown }).code ?? '')} ${isBusy_cause(c)}` : '';
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The application's libSQL client.
 *
 * Remote Turso is returned as is: it queues concurrent writers on the server. A LOCAL FILE (development,
 * the browser tests) has no such queue: when a second process (a test, db:studio) holds the write lock,
 * SQLite answers SQLITE_BUSY at once. For file URLs only, execute/batch/transaction/executeMultiple
 * therefore wait and retry for a bounded time, then rethrow the original error. Any other error is
 * never retried. The libSQL client does not expose SQLite's busy timeout, hence this wrapper.
 */
export function createDbClient({ url, authToken, maxWaitMs = 5000 }: DbClientOptions): Client {
  const client = createClient({ url, authToken });
  if (!url.startsWith('file:')) return client;

  const retrying = new Set<PropertyKey>(['execute', 'batch', 'transaction', 'executeMultiple']);
  return new Proxy(client, {
    get(target, prop) {
      const value = (target as never)[prop as never] as unknown;
      if (typeof value !== 'function') return value;
      const fn = (value as (...a: unknown[]) => Promise<unknown>).bind(target);
      if (!retrying.has(prop)) return fn;
      return async (...args: unknown[]) => {
        const started = Date.now();
        for (let attempt = 0; ; attempt++) {
          try {
            return await fn(...args);
          } catch (e) {
            if (!isBusy(e) || Date.now() - started >= maxWaitMs) throw e;
            // A statement that failed with BUSY stays unfinalized on its connection; a later COMMIT on a
            // connection in that state fails ("SQL statements in progress"). Drop the connection before retrying
            // (the client opens a fresh one on next use).
            try {
              target.reconnect();
            } catch {
              /* the next attempt reports the real problem */
            }
            await sleep(Math.min(20 * (attempt + 1), 200) + Math.floor(Math.random() * 15)); // back off, with jitter
          }
        }
      };
    },
  });
}

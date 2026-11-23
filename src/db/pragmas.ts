import type { Client, Transaction } from '@libsql/client';

/**
 * Settings the ledger depends on.
 *  - foreign_keys:       enforce FKs and ON DELETE rules.
 *  - recursive_triggers: make `INSERT OR REPLACE` fire the BEFORE DELETE triggers of the row it
 *                        replaces. Without it REPLACE silently bypasses every append-only guard
 *                        (audit log, posted entries, receipts, transfers).
 *
 * @libsql/client opens a NEW connection for every transaction, so a pragma set once on the client
 * is lost. Always start write transactions with beginWrite(), never client.transaction('write').
 */
export async function beginWrite(client: Client): Promise<Transaction> {
  const tx = await client.transaction('write');
  try {
    await tx.execute('PRAGMA foreign_keys = ON');
    await tx.execute('PRAGMA recursive_triggers = ON');
  } catch (e) {
    await tx.rollback();
    throw e;
  }
  return tx;
}

/** For one-off statements outside a transaction (e.g. migrations). */
export async function applyDbPragmas(client: Client) {
  await client.execute('PRAGMA foreign_keys = ON');
  await client.execute('PRAGMA recursive_triggers = ON');
}

/**
 * Creates a FRESH, migrated throw-away database for the browser tests (T4 journey).
 * Always a local file that is deleted first: never a shared or production database.
 * Usage: tsx scripts/e2e-db.ts   (called by playwright.config.ts before the server starts)
 */
import { rmSync } from 'node:fs';
import { createClient } from '@libsql/client';
import { migrateDb } from '../src/db/migrate';

const FILE = './e2e-auth.db';
for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(FILE + suffix, { force: true });
const db = createClient({ url: `file:${FILE}` });
// WAL: the browser tests read this file directly while the server writes it. In the default journal mode a
// reader can block the writer ("database is locked"); in WAL it cannot. (Turso in production is remote.)
await db.execute('PRAGMA journal_mode = WAL');
await migrateDb(db);
db.close();
console.log(`✔ fresh e2e database ${FILE}`);

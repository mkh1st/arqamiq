/**
 * Applies Drizzle migrations, then (re)applies ledger triggers.
 * Usage: TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... npm run db:migrate
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { applyDbPragmas } from './pragmas';

export async function migrateDb(client: Client) {
  await migrate(drizzle(client), { migrationsFolder: 'drizzle' });
  const triggers = readFileSync(fileURLToPath(new URL('./triggers.sql', import.meta.url)), 'utf8');
  await client.executeMultiple(triggers);
  await applyDbPragmas(client);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const client = createClient({
    url: process.env.TURSO_DATABASE_URL ?? 'file:./local.db',
    authToken: process.env.TURSO_AUTH_TOKEN,
  });
  await migrateDb(client);
  console.log('✔ migrations + ledger triggers applied');
}

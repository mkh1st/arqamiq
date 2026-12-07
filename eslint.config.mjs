// eslint-config-next 16 ships native flat configs (no FlatCompat needed).
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

// Direct database access is only allowed in the tenant-scoped repo and the ledger writer
// (CONTEXT §4.3, AGENT_SKILLS §0). Everything else must go through tenantDb(ctx) / postEntry().
const dbPatterns = [
  {
    // gitignore-style: a path under an excluded parent cannot be re-included, so we exclude the db folder's
    // children one level at a time, re-allow the repo entry point, and exclude anything deeper again.
    group: ['@/db/*', '!@/db/repo', '@/db/*/**', '**/db/*', '!**/db/repo', '**/db/*/**'],
    message: 'Import the database layer only through @/db/repo (tenantDb). Raw db, schema and write helpers are not for application code.',
  },
  { group: ['@libsql/client', '@libsql/client/*', 'drizzle-orm/libsql*'], message: 'Database drivers are only allowed in src/db, src/server/ledger and src/server/auth.' },
];
const dbPaths = [{ name: '@/db', message: 'Import the database layer only through @/db/repo.' }];

// INSERT OR REPLACE deletes conflicting rows and can overwrite append-only data
// (see src/db/pragmas.ts). Banned in application source, in plain and template strings.
const REPLACE_SQL = String.raw`/\b(OR\s+REPLACE|REPLACE\s+INTO)\b/i`;
const dbImportRe = String.raw`/(^|\/)db(\/|$)|^@libsql\/|^drizzle-orm\/libsql/`;
const replaceMessage = 'INSERT OR REPLACE / REPLACE INTO is forbidden: it deletes rows and bypasses append-only guards. Use INSERT ... ON CONFLICT DO UPDATE.';

const replaceSelectors = [
  { selector: `Literal[value=${REPLACE_SQL}]`, message: replaceMessage },
  { selector: `TemplateElement[value.raw=${REPLACE_SQL}]`, message: replaceMessage },
];
// D14: write transactions only through withWrite() (src/db/write.ts, built on beginWrite() in src/db/pragmas.ts).
// drizzle's db.transaction() and client.transaction()/batch() open connections where recursive_triggers is OFF,
// so INSERT OR REPLACE would bypass every append-only guard.
const txMessage = 'Open write transactions only through withWrite() (src/db/write.ts). Raw .transaction()/.batch() skip the ledger pragmas (D14).';
const txBan = [
  { selector: "CallExpression[callee.property.name='transaction']", message: txMessage },
  { selector: "CallExpression[callee.property.name='batch']", message: txMessage },
];
// no-restricted-imports does not see import('...'): block dynamic database imports too.
const dynamicDbImport = { selector: `ImportExpression[source.value=${dbImportRe}]`, message: 'Dynamic import of the database layer is forbidden here. Use src/db/repo or src/server/ledger.' };

const config = [
  { ignores: ['.ai/**', 'test-results/**', 'playwright-report/**', '.next/**', 'node_modules/**', 'drizzle/**', 'next-env.d.ts', '.next-voucher-backup/**', '.codex-*/**', '.android-build/**', '.idea/**', 'android/**', 'aq-*/**', 'node-compile-cache/**', 'playwright-transform-cache/**', 'tsx-*/**'] },
  ...nextVitals,
  ...nextTs,
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: dbPatterns, paths: dbPaths }],
      'no-restricted-syntax': ['error', ...replaceSelectors, dynamicDbImport, ...txBan],
    },
  },
  // Test scripts use `cond ? ok() : bad()` statements.
  { files: ['scripts/**'], rules: { '@typescript-eslint/no-unused-expressions': ['warn', { allowTernary: true, allowShortCircuit: true }] } },
  // Allowed zones: the db layer itself, its repo, the ledger writer, the auth module (Better Auth needs the db adapter) and tenant provisioning (one transaction creates the tenant itself).
  { files: ['src/db/**', 'src/server/ledger/**', 'src/server/auth/**', 'src/server/tenants/**'], rules: { 'no-restricted-imports': 'off', 'no-restricted-syntax': ['error', ...replaceSelectors, ...txBan] } },
  // The two wrapper files are the only places allowed to open a transaction; tests may spy on one.
  { files: ['src/db/pragmas.ts', 'src/db/write.ts'], rules: { 'no-restricted-syntax': ['error', ...replaceSelectors] } },
  // Tests spin up throw-away SQLite files (migrateDb/seed), attack with INSERT OR REPLACE and spy on transactions. Guard rules are tested separately on non-*.test.ts virtual files.
  { files: ['src/**/*.test.ts'], rules: { 'no-restricted-syntax': 'off', 'no-restricted-imports': 'off' } },
];

export default config;

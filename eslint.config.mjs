// eslint-config-next 16 ships native flat configs (no FlatCompat needed).
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

// Direct database access is only allowed in the tenant-scoped repo and the ledger writer
// (CONTEXT §4.3, AGENT_SKILLS §0). Everything else must go through tenantDb(ctx) / postEntry().
const dbPatterns = [
  { group: ['@/db', '@/db/*', '**/db', '**/db/*', '**/db/**'], message: 'Import the database only from src/db/repo or src/server/ledger. Use tenantDb(ctx).' },
  { group: ['@libsql/client', '@libsql/client/*', 'drizzle-orm/libsql*'], message: 'Database drivers are only allowed in src/db and src/server/ledger.' },
];

// INSERT OR REPLACE deletes conflicting rows and can overwrite append-only data
// (see src/db/pragmas.ts). Banned in application source, in plain and template strings.
const REPLACE_SQL = String.raw`/\b(OR\s+REPLACE|REPLACE\s+INTO)\b/i`;
const dbImportRe = String.raw`/(^|\/)db(\/|$)|^@libsql\/|^drizzle-orm\/libsql/`;
const replaceMessage = 'INSERT OR REPLACE / REPLACE INTO is forbidden: it deletes rows and bypasses append-only guards. Use INSERT ... ON CONFLICT DO UPDATE.';

const replaceSelectors = [
  { selector: `Literal[value=${REPLACE_SQL}]`, message: replaceMessage },
  { selector: `TemplateElement[value.raw=${REPLACE_SQL}]`, message: replaceMessage },
];
// no-restricted-imports does not see import('...'): block dynamic database imports too.
const dynamicDbImport = { selector: `ImportExpression[source.value=${dbImportRe}]`, message: 'Dynamic import of the database layer is forbidden here. Use src/db/repo or src/server/ledger.' };

const config = [
  { ignores: ['.ai/**', 'test-results/**', 'playwright-report/**', '.next/**', 'node_modules/**', 'drizzle/**', 'next-env.d.ts'] },
  ...nextVitals,
  ...nextTs,
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: dbPatterns }],
      'no-restricted-syntax': ['error', ...replaceSelectors, dynamicDbImport],
    },
  },
  // Test scripts use `cond ? ok() : bad()` statements.
  { files: ['scripts/**'], rules: { '@typescript-eslint/no-unused-expressions': ['warn', { allowTernary: true, allowShortCircuit: true }] } },
  // Allowed zones: the db layer itself, its repo, the ledger writer, and the auth module (Better Auth needs the db adapter).
  { files: ['src/db/**', 'src/server/ledger/**', 'src/server/auth/**'], rules: { 'no-restricted-imports': 'off', 'no-restricted-syntax': ['error', ...replaceSelectors] } },
];

export default config;

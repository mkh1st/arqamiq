/**
 * ArqamiQ — database schema (Drizzle ORM, SQLite / Turso libSQL).
 *
 * READ FIRST: .ai/LEDGER_RULES.md. The rules there are enforced by src/db/triggers.sql.
 *
 * Conventions
 *  - IDs: ULID text (sortable, client-generatable for future offline sync).
 *  - Money: INTEGER poisha (৳1 = 100). Never REAL.
 *  - Quantities of goods: INTEGER milli-units (1.5 bosta = 1500).
 *  - Business dates: TEXT 'YYYY-MM-DD' in Asia/Dhaka. Audit timestamps: INTEGER epoch ms.
 *  - Every tenant-owned table has `tenant_id`; all access goes through src/db/repo (tenantDb).
 */
import { sql } from 'drizzle-orm';
import {
  sqliteTable,
  sqliteView,
  text,
  integer,
  index,
  uniqueIndex,
  primaryKey,
  check,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import { ulid } from 'ulid';
import { WS_SQL } from './ws';

// ───────────────────────── helpers ─────────────────────────
const id = () => text('id').primaryKey().$defaultFn(() => ulid());
const tenantId = () =>
  text('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'restrict' });
const createdAt = () =>
  integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date());
const updatedAt = () =>
  integer('updated_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date());
const money = (name: string) => integer(name).notNull().default(0); // poisha

// ───────────────────────── enums (TS-level; critical ones also CHECKed) ─────────────────────────
export const INSTITUTION_TYPES = ['madrasah', 'mosque', 'school', 'orphanage', 'shop', 'club', 'committee', 'personal'] as const;
export const MEMBER_ROLES = ['inst_admin', 'cashier', 'collector'] as const;
export const EDITABLE_ROLES = ['cashier', 'collector'] as const;
export const HEAD_KINDS = ['income', 'expense'] as const;
export const ACCOUNT_TYPES = [
  'asset_cash', // physical cash box of a fund
  'asset_bank', // bank account (per payment method)
  'asset_mobile', // bKash / Nagad / Bangla QR settlement (per payment method)
  'asset_inventory', // valued in-kind goods held by a fund
  'asset_receivable', // loan given to a party (lender asset, per fund × party)
  'liability_loan', // loan borrowed from a party (liability, per fund × party)
  'equity_interfund', // inter-fund clearing (sums to 0 across all funds)
  'equity_opening', // opening balance equity (migration from paper books)
  'income', // per (fund, head)
  'expense', // per (fund, head)
] as const;
export const LIQUID_ACCOUNT_TYPES = ['asset_cash', 'asset_bank', 'asset_mobile'] as const;
export const PARTY_TYPES = ['person', 'bank', 'org'] as const;
export const ENTRY_TYPES = [
  'income',
  'expense',
  'transfer',
  'cash_move',
  'loan_receive',
  'loan_repay',
  'loan_give',
  'loan_collect',
  'goods_receipt',
  'goods_sale',
  'goods_distribution',
  'goods_writeoff',
  'opening_balance',
  'reversal',
] as const;
export const PAYMENT_METHOD_TYPES = ['cash', 'bank', 'bkash', 'nagad', 'bangla_qr'] as const;
export const INTEGRITY_CHECK_TYPES = [
  'balance_drift',
  'trial_balance',
  'interfund_nonzero',
  'receipt_gap',
  'receipt_book_drift',
] as const;
export const INTEGRITY_RUN_STATUSES = ['running', 'completed', 'partial', 'failed'] as const;

// ═════════════════════════ AUTH (Better Auth compatible) ═════════════════════════
export const users = sqliteTable(
  'users',
  {
    id: id(),
    name: text('name').notNull(),
    // Better Auth requires email; mobile-only users get `<mobile>@phone.arqamiq.app` (see CONTEXT.md §Auth).
    email: text('email').notNull(),
    emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
    mobile: text('mobile'), // E.164: +8801XXXXXXXXX
    image: text('image'),
    locale: text('locale', { enum: ['bn', 'en'] }).notNull().default('bn'),
    isSuperAdmin: integer('is_super_admin', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    mustChangePassword: integer('must_change_password', { mode: 'boolean' }).notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('users_email_uq').on(t.email), uniqueIndex('users_mobile_uq').on(t.mobile)],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    activeTenantId: text('active_tenant_id').references(() => tenants.id),
    /** Set while a Super Admin impersonates; userId is then the *target* user. */
    impersonationSessionId: text('impersonation_session_id').references(
      (): AnySQLiteColumn => impersonationSessions.id,
    ),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('sessions_token_uq').on(t.token), index('sessions_user_idx').on(t.userId)],
);

export const authAccounts = sqliteTable(
  'auth_accounts',
  {
    id: id(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(), // 'credential' | 'google' ...
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp_ms' }),
    refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp_ms' }),
    scope: text('scope'),
    password: text('password'), // hash (Better Auth scrypt)
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('auth_accounts_user_idx').on(t.userId)],
);

export const verifications = sqliteTable('verifications', {
  id: id(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Fixed-window counters for login/signup throttling (src/server/auth/limiter.ts) and Better Auth's own
 * HTTP rate limit. Shared by every serverless instance, unlike in-memory counters. `key` never holds
 * personal data: identifiers are hashed before use.
 */
export const rateLimits = sqliteTable(
  'rate_limits',
  {
    id: id(),
    key: text('key').notNull(),
    count: integer('count').notNull().default(0),
    lastRequest: integer('last_request').notNull(), // epoch ms: start of the current window
  },
  (t) => [uniqueIndex('rate_limits_key_uq').on(t.key)],
);

// ═════════════════════════ TENANCY & RBAC ═════════════════════════
export const tenants = sqliteTable(
  'tenants',
  {
    id: id(),
    slug: text('slug').notNull(), // used in URLs & receipt share links
    type: text('type', { enum: INSTITUTION_TYPES }).notNull().default('madrasah'),
    name: text('name').notNull(),
    nameBn: text('name_bn'),
    mobile: text('mobile').notNull(),
    email: text('email'),
    address: text('address').notNull(),
    logoKey: text('logo_key'), // R2 object key
    receiptPrefix: text('receipt_prefix').notNull().default('AQ'),
    defaultLocale: text('default_locale', { enum: ['bn', 'en'] }).notNull().default('bn'),
    status: text('status', { enum: ['active', 'suspended'] }).notNull().default('active'),
    /** JSON blob for non-relational preferences (receipt footer, theme, etc). Never ledger data. */
    settings: text('settings', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('tenants_slug_uq').on(t.slug)],
);

export const tenantSlugAliases = sqliteTable('tenant_slug_aliases', {
  slug: text('slug').primaryKey(),
  tenantId: tenantId(),
});

export const memberships = sqliteTable(
  'memberships',
  {
    id: id(),
    tenantId: tenantId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: MEMBER_ROLES }).notNull(),
    status: text('status', { enum: ['invited', 'active', 'disabled'] }).notNull().default('active'),
    invitedBy: text('invited_by').references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('memberships_tenant_user_uq').on(t.tenantId, t.userId),
    index('memberships_user_idx').on(t.userId),
    check('memberships_role_ck', sql`${t.role} IN ('inst_admin','cashier','collector')`),
  ],
);

export const rolePermissions = sqliteTable(
  'role_permissions',
  {
    id: id(),
    tenantId: tenantId(),
    role: text('role', { enum: EDITABLE_ROLES }).notNull(),
    capability: text('capability').notNull(),
    allowed: integer('allowed', { mode: 'boolean' }).notNull(),
    unconditional: integer('unconditional', { mode: 'boolean' }).notNull().default(false),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => users.id),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('rp_tenant_role_cap_uq').on(t.tenantId, t.role, t.capability),
    index('rp_tenant_idx').on(t.tenantId),
    check('rp_role_ck', sql`${t.role} IN ('cashier','collector')`),
  ],
);

export const receiptBooks = sqliteTable('receipt_books', {
  id: id(),
  tenantId: tenantId(),
  bookNumber: text('book_no').notNull(),
  pageFrom: integer('page_from').notNull(),
  pageTo: integer('page_to').notNull(),
  totalCollectedAmount: money('total_collected_amount').default(0),
  createdBy: text('created_by').notNull().references(() => users.id),
  status: text('status', { enum: ['available', 'assigned', 'completed'] }).notNull().default('available'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex('receipt_books_tenant_book_uq').on(t.tenantId, t.bookNumber),
  index('receipt_books_tenant_pages_idx').on(t.tenantId, t.pageFrom, t.pageTo),
  check('receipt_books_pages_ck', sql`${t.pageFrom} >= 1 AND ${t.pageTo} >= ${t.pageFrom}`),
  check('receipt_books_status_ck', sql`${t.status} IN ('available', 'assigned', 'completed')`),
  check('receipt_books_amount_ck', sql`${t.totalCollectedAmount} >= 0`),
]);

export const receiptBookAssignments = sqliteTable('receipt_book_assignments', {
  id: id(),
  tenantId: tenantId(),
  bookId: text('book_id').notNull().references(() => receiptBooks.id),
  membershipId: text('membership_id').notNull().references(() => memberships.id),
  pageFrom: integer('page_from').notNull(),
  pageTo: integer('page_to').notNull(),
  amountCollected: integer('amount_collected'),
  lastUsedPage: integer('last_used_page'),
  status: text('status', { enum: ['active', 'returned'] }).notNull().default('active'),
  assignedBy: text('assigned_by').notNull().references(() => users.id),
  assignedAt: integer('assigned_at', { mode: 'timestamp_ms' }).notNull(),
  returnedBy: text('returned_by').references(() => users.id),
  returnedAt: integer('returned_at', { mode: 'timestamp_ms' }),
  returnNote: text('return_note'),
}, (t) => [
  uniqueIndex('rba_active_book_uq').on(t.bookId).where(sql`${t.status} = 'active'`),
  index('rba_tenant_member_idx').on(t.tenantId, t.membershipId, t.status),
  index('rba_tenant_book_idx').on(t.tenantId, t.bookId),
  check('rba_pages_ck', sql`${t.pageFrom} >= 1 AND ${t.pageTo} >= ${t.pageFrom} AND (${t.lastUsedPage} IS NULL OR ${t.lastUsedPage} BETWEEN ${t.pageFrom} AND ${t.pageTo})`),
  check('rba_status_ck', sql`(${t.status} = 'active' AND ${t.amountCollected} IS NULL AND ${t.lastUsedPage} IS NULL AND ${t.returnedBy} IS NULL AND ${t.returnedAt} IS NULL AND ${t.returnNote} IS NULL) OR (${t.status} = 'returned' AND ${t.amountCollected} IS NOT NULL AND ${t.amountCollected} >= 0 AND ${t.returnedBy} IS NOT NULL AND ${t.returnedAt} IS NOT NULL)`),
]);

/** Collectors may only post income to these heads (optionally restricted to one fund). */
export const memberHeadScopes = sqliteTable(
  'member_head_scopes',
  {
    tenantId: tenantId(),
    membershipId: text('membership_id')
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    headId: text('head_id')
      .notNull()
      .references(() => heads.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.membershipId, t.headId] })],
);

export const impersonationSessions = sqliteTable(
  'impersonation_sessions',
  {
    id: id(),
    actorUserId: text('actor_user_id')
      .notNull()
      .references(() => users.id), // the Super Admin
    targetUserId: text('target_user_id')
      .notNull()
      .references(() => users.id),
    tenantId: tenantId(),
    reason: text('reason').notNull(),
    mode: text('mode', { enum: ['read', 'write'] }).notNull().default('read'),
    elevatedAt: integer('elevated_at', { mode: 'timestamp_ms' }),
    elevationReason: text('elevation_reason'),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(), // max 30 min
    endedAt: integer('ended_at', { mode: 'timestamp_ms' }),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
  },
  (t) => [
    index('imp_actor_idx').on(t.actorUserId),
    index('imp_tenant_idx').on(t.tenantId),
    check('imp_reason_ck', sql`length(trim(${t.reason}, ${sql.raw(WS_SQL)})) >= 10`),
    check('imp_self_ck', sql`${t.actorUserId} <> ${t.targetUserId}`),
    check(
      'imp_write_ck',
      sql`${t.mode} = 'read' OR (${t.elevatedAt} IS NOT NULL AND length(trim(coalesce(${t.elevationReason},''), ${sql.raw(WS_SQL)})) >= 10)`,
    ),
  ],
);

// ═════════════════════════ FUNDS / HEADS ═════════════════════════
export const funds = sqliteTable(
  'funds',
  {
    id: id(),
    tenantId: tenantId(),
    code: text('code').notNull(), // GF, MF, FF, custom
    name: text('name').notNull(),
    nameBn: text('name_bn'),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false), // preselected in entry form (GF)
    isSystem: integer('is_system', { mode: 'boolean' }).notNull().default(false), // seeded; cannot delete
    /** Shariah/donor-restricted (e.g. Zakat). Outgoing transfers need maker-checker. */
    isRestricted: integer('is_restricted', { mode: 'boolean' }).notNull().default(false),
    allowOverdraft: integer('allow_overdraft', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('funds_tenant_code_uq').on(t.tenantId, t.code)],
);

export const heads = sqliteTable(
  'heads',
  {
    id: id(),
    tenantId: tenantId(),
    kind: text('kind', { enum: HEAD_KINDS }).notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    nameBn: text('name_bn'),
    /** 'global' = usable in every fund; 'fund' = only funds listed in head_funds. */
    scope: text('scope', { enum: ['global', 'fund'] }).notNull().default('global'),
    /** System heads (e.g. GOODS_GAIN, GOODS_LOSS, GOODS_DIST) are created by the seeder. */
    isSystem: integer('is_system', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('heads_tenant_code_uq').on(t.tenantId, t.code),
    check('heads_kind_ck', sql`${t.kind} IN ('income','expense')`),
  ],
);

export const headFunds = sqliteTable(
  'head_funds',
  {
    tenantId: tenantId(),
    headId: text('head_id')
      .notNull()
      .references(() => heads.id, { onDelete: 'cascade' }),
    fundId: text('fund_id')
      .notNull()
      .references(() => funds.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.headId, t.fundId] })],
);

export const headSubtypes = sqliteTable(
  'head_subtypes',
  {
    id: id(),
    tenantId: tenantId(),
    headId: text('head_id')
      .notNull()
      .references(() => heads.id, { onDelete: 'cascade' }),
    code: text('code').notNull(), // ZAKAT, FITRA, SADAQAH, MANNAT, ADMISSION_FEE ...
    name: text('name').notNull(),
    nameBn: text('name_bn'),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('subtypes_head_code_uq').on(t.headId, t.code)],
);

// ═════════════════════════ PAYMENT METHODS ═════════════════════════
export const paymentMethods = sqliteTable(
  'payment_methods',
  {
    id: id(),
    tenantId: tenantId(),
    type: text('type', { enum: PAYMENT_METHOD_TYPES }).notNull(),
    label: text('label').notNull(), // "Cash Box", "Islami Bank A/C 1234", "bKash Merchant"
    accountNumber: text('account_number'),
    donorTransferEnabled: integer('donor_transfer_enabled', { mode: 'boolean' }).notNull().default(false),
    /** AES-GCM encrypted JSON (bKash app key/secret etc). Key in env, never in DB. */
    configEncrypted: text('config_encrypted'),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index('pm_tenant_idx').on(t.tenantId)],
);

// ═════════════════════════ DOUBLE-ENTRY LEDGER ═════════════════════════
/**
 * Chart of accounts, auto-provisioned per (fund × type × head|paymentMethod|party).
 * `balance` = Σ(debit − credit) of POSTED lines; maintained ONLY by trigger.
 */
export const ledgerAccounts = sqliteTable(
  'ledger_accounts',
  {
    id: id(),
    tenantId: tenantId(),
    fundId: text('fund_id')
      .notNull()
      .references(() => funds.id),
    type: text('type', { enum: ACCOUNT_TYPES }).notNull(),
    headId: text('head_id').references(() => heads.id), // required for income/expense
    paymentMethodId: text('payment_method_id').references(() => paymentMethods.id), // required for bank/mobile
    partyId: text('party_id').references((): AnySQLiteColumn => parties.id), // required for liability_loan/asset_receivable
    /** Deterministic key: `${fundId}:${type}:${headId ?? paymentMethodId ?? partyId ?? '-'}` (avoids NULL-in-unique). */
    key: text('key').notNull(),
    name: text('name').notNull(),
    balance: integer('balance').notNull().default(0), // poisha, debit-positive. TRIGGER-MANAGED.
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('la_tenant_key_uq').on(t.tenantId, t.key),
    index('la_fund_idx').on(t.tenantId, t.fundId),
    check(
      'la_type_ck',
      sql`${t.type} IN ('asset_cash','asset_bank','asset_mobile','asset_inventory','asset_receivable','liability_loan','equity_interfund','equity_opening','income','expense')`,
    ),
    check('la_head_ck', sql`${t.type} NOT IN ('income','expense') OR ${t.headId} IS NOT NULL`),
    check('la_pm_ck', sql`${t.type} NOT IN ('asset_bank','asset_mobile') OR ${t.paymentMethodId} IS NOT NULL`),
    check('la_party_ck', sql`${t.type} NOT IN ('liability_loan','asset_receivable') OR ${t.partyId} IS NOT NULL`),
  ],
);

export const journalEntries = sqliteTable(
  'journal_entries',
  {
    id: id(),
    tenantId: tenantId(),
    type: text('type', { enum: ENTRY_TYPES }).notNull(),
    /** 'draft' only exists inside the posting transaction. Posted entries are immutable. */
    status: text('status', { enum: ['draft', 'posted'] }).notNull().default('draft'),
    entryDate: text('entry_date').notNull(), // 'YYYY-MM-DD' Asia/Dhaka
    fiscalYear: integer('fiscal_year').notNull(), // = year(entry_date) (calendar FY)
    // Denormalised context for fast reports & receipts
    fundId: text('fund_id').references(() => funds.id), // primary fund (null for transfers)
    headId: text('head_id').references(() => heads.id),
    subtypeId: text('subtype_id').references(() => headSubtypes.id),
    donorId: text('donor_id').references(() => donors.id),
    paymentMethodId: text('payment_method_id').references(() => paymentMethods.id),
    amount: money('amount'), // total debits (poisha), for display
    isInKind: integer('is_in_kind', { mode: 'boolean' }).notNull().default(false),
    memo: text('memo'),
    slipNumber: text('slip_number'),
    receiptBookId: text('receipt_book_id').references(() => receiptBooks.id),
    receiptBookAssignmentId: text('receipt_book_assignment_id').references(() => receiptBookAssignments.id),
    payerName: text('payer_name'), // walk-in donor without a donor record
    reversesEntryId: text('reverses_entry_id').references((): AnySQLiteColumn => journalEntries.id),
    reversalReason: text('reversal_reason'),
    idempotencyKey: text('idempotency_key').notNull(), // client ULID; retries are no-ops
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id), // effective user
    actorUserId: text('actor_user_id')
      .notNull()
      .references(() => users.id), // real human (≠ createdBy when impersonating)
    impersonationSessionId: text('impersonation_session_id').references(() => impersonationSessions.id),
    postedAt: integer('posted_at', { mode: 'timestamp_ms' }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('je_idem_uq').on(t.tenantId, t.idempotencyKey),
    uniqueIndex('je_reverses_uq').on(t.reversesEntryId), // an entry can be reversed at most once
    uniqueIndex('je_receipt_book_page_uq').on(t.tenantId, t.receiptBookId, t.slipNumber)
      .where(sql`${t.receiptBookId} IS NOT NULL AND ${t.reversesEntryId} IS NULL`),
    index('je_receipt_book_assignment_idx').on(t.tenantId, t.receiptBookAssignmentId)
      .where(sql`${t.receiptBookAssignmentId} IS NOT NULL`),
    index('je_tenant_date_idx').on(t.tenantId, t.entryDate),
    index('je_donor_idx').on(t.tenantId, t.donorId),
    index('je_fund_head_idx').on(t.tenantId, t.fundId, t.headId, t.entryDate),
    check('je_amount_ck', sql`${t.amount} >= 0`),
    check('je_fy_ck', sql`${t.fiscalYear} = CAST(substr(${t.entryDate},1,4) AS INTEGER)`),
    check(
      'je_reversal_ck',
      sql`(${t.type} = 'reversal') = (${t.reversesEntryId} IS NOT NULL) AND (${t.type} <> 'reversal' OR length(trim(coalesce(${t.reversalReason},''), ${sql.raw(WS_SQL)})) > 0)`,
    ),
  ],
);

export const receiptBookLinks = sqliteTable('receipt_book_links', {
  id: id(),
  tenantId: tenantId(),
  entryId: text('entry_id').notNull().references(() => journalEntries.id),
  bookId: text('book_id').notNull().references(() => receiptBooks.id),
  assignmentId: text('assignment_id').notNull().references(() => receiptBookAssignments.id),
  page: integer('page').notNull(),
  linkedBy: text('linked_by').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('rbl_entry_uq').on(t.entryId),
  uniqueIndex('rbl_page_uq').on(t.tenantId, t.bookId, t.page),
  index('rbl_assignment_idx').on(t.tenantId, t.assignmentId),
]);

export const journalLines = sqliteTable(
  'journal_lines',
  {
    id: id(),
    tenantId: tenantId(),
    entryId: text('entry_id')
      .notNull()
      .references(() => journalEntries.id, { onDelete: 'restrict' }),
    lineNo: integer('line_no').notNull(),
    accountId: text('account_id')
      .notNull()
      .references(() => ledgerAccounts.id),
    fundId: text('fund_id')
      .notNull()
      .references(() => funds.id), // denormalised from account (trigger-verified)
    headId: text('head_id').references(() => heads.id), // denormalised from account
    debit: money('debit'),
    credit: money('credit'),
    memo: text('memo'),
  },
  (t) => [
    uniqueIndex('jl_entry_line_uq').on(t.entryId, t.lineNo),
    index('jl_account_idx').on(t.accountId),
    index('jl_tenant_fund_idx').on(t.tenantId, t.fundId),
    check('jl_nonneg_ck', sql`${t.debit} >= 0 AND ${t.credit} >= 0`),
    check('jl_one_side_ck', sql`(${t.debit} > 0) <> (${t.credit} > 0)`),
  ],
);

/** Months closed for posting ('YYYY-MM'). */
export const periodLocks = sqliteTable(
  'period_locks',
  {
    tenantId: tenantId(),
    period: text('period').notNull(),
    lockedBy: text('locked_by')
      .notNull()
      .references(() => users.id),
    lockedAt: integer('locked_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.period] })],
);

// ═════════════════════════ RECEIPTS ═════════════════════════
export const receiptSequences = sqliteTable(
  'receipt_sequences',
  {
    tenantId: tenantId(),
    year: integer('year').notNull(),
    lastNo: integer('last_no').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.year] })],
);

export const receipts = sqliteTable(
  'receipts',
  {
    id: id(),
    tenantId: tenantId(),
    entryId: text('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    year: integer('year').notNull(),
    seq: integer('seq').notNull(),
    receiptNo: text('receipt_no').notNull(), // `${prefix}-${year}-${seq:06}`
    donorId: text('donor_id').references(() => donors.id),
    /** Unguessable token for public share link (WhatsApp). */
    shareToken: text('share_token').notNull(),
    pdfKey: text('pdf_key'), // optional cached PDF in R2
    voidedByEntryId: text('voided_by_entry_id').references(() => journalEntries.id), // set when reversed
    issuedAt: integer('issued_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('receipts_entry_uq').on(t.entryId),
    uniqueIndex('receipts_no_uq').on(t.tenantId, t.receiptNo),
    uniqueIndex('receipts_seq_uq').on(t.tenantId, t.year, t.seq),
    uniqueIndex('receipts_share_uq').on(t.shareToken),
  ],
);

// ═════════════════════════ DONORS ═════════════════════════
export const donors = sqliteTable(
  'donors',
  {
    id: id(),
    tenantId: tenantId(),
    /** Per-tenant unique donor ID printed on receipts & used for portal login, e.g. 'D-0001'. */
    donorCode: text('donor_code').notNull(),
    name: text('name').notNull(),
    nameBn: text('name_bn'),
    mobile: text('mobile'),
    email: text('email'),
    address: text('address'),
    notes: text('notes'),
    pinHash: text('pin_hash'), // null = portal login disabled
    pinFailedAttempts: integer('pin_failed_attempts').notNull().default(0),
    pinLockedUntil: integer('pin_locked_until', { mode: 'timestamp_ms' }),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('donors_tenant_code_uq').on(t.tenantId, t.donorCode),
    index('donors_tenant_mobile_idx').on(t.tenantId, t.mobile),
    index('donors_tenant_name_idx').on(t.tenantId, t.name),
  ],
);

export const donorSessions = sqliteTable(
  'donor_sessions',
  {
    id: id(),
    donorId: text('donor_id')
      .notNull()
      .references(() => donors.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(), // sha-256 of cookie token
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    ipAddress: text('ip_address'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('donor_sessions_token_uq').on(t.tokenHash)],
);

// ═════════════════════════ PLEDGES (off-ledger commitments) ═════════════════════════
export const pledges = sqliteTable(
  'pledges',
  {
    id: id(),
    tenantId: tenantId(),
    donorId: text('donor_id')
      .notNull()
      .references(() => donors.id),
    fundId: text('fund_id')
      .notNull()
      .references(() => funds.id),
    headId: text('head_id')
      .notNull()
      .references(() => heads.id),
    subtypeId: text('subtype_id').references(() => headSubtypes.id),
    frequency: text('frequency', { enum: ['monthly', 'yearly'] }).notNull(),
    amount: integer('amount').notNull(), // current per-period commitment (poisha)
    startPeriod: text('start_period').notNull(), // 'YYYY-MM' (monthly) | 'YYYY' (yearly)
    endPeriod: text('end_period'), // null = open-ended
    status: text('status', { enum: ['active', 'paused', 'cancelled', 'completed'] })
      .notNull()
      .default('active'),
    notes: text('notes'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('pledges_tenant_donor_idx').on(t.tenantId, t.donorId),
    check('pledges_amount_ck', sql`${t.amount} > 0`),
    check(
      'pledges_period_ck',
      sql`(${t.frequency} = 'monthly' AND length(${t.startPeriod}) = 7) OR (${t.frequency} = 'yearly' AND length(${t.startPeriod}) = 4)`,
    ),
  ],
);

/** One row per pledge per period; `due_amount` is a snapshot so later amount changes don't rewrite history. */
export const pledgePeriods = sqliteTable(
  'pledge_periods',
  {
    id: id(),
    tenantId: tenantId(),
    pledgeId: text('pledge_id')
      .notNull()
      .references(() => pledges.id, { onDelete: 'restrict' }),
    period: text('period').notNull(),
    dueAmount: integer('due_amount').notNull(),
    paidAmount: integer('paid_amount').notNull().default(0), // TRIGGER-MANAGED from allocations
    status: text('status', { enum: ['unpaid', 'partial', 'paid', 'waived'] }).notNull().default('unpaid'),
  },
  (t) => [
    uniqueIndex('pp_pledge_period_uq').on(t.pledgeId, t.period),
    index('pp_tenant_status_idx').on(t.tenantId, t.status),
    check('pp_paid_ck', sql`${t.paidAmount} >= 0 AND ${t.paidAmount} <= ${t.dueAmount}`),
  ],
);

/** Links posted income entries to pledge periods. Negative amount = un-allocation (on reversal). */
export const pledgeAllocations = sqliteTable(
  'pledge_allocations',
  {
    id: id(),
    tenantId: tenantId(),
    pledgePeriodId: text('pledge_period_id')
      .notNull()
      .references(() => pledgePeriods.id),
    entryId: text('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    amount: integer('amount').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('pa_period_idx').on(t.pledgePeriodId),
    index('pa_entry_idx').on(t.entryId),
    check('pa_amount_ck', sql`${t.amount} <> 0`),
  ],
);

// ═════════════════════════ IN-KIND GOODS ═════════════════════════
/** tenant_id NULL = system unit (kg, mon, bosta, piece, head, katha, decimal, litre). */
export const goodsUnits = sqliteTable(
  'goods_units',
  {
    id: id(),
    tenantId: text('tenant_id').references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    nameBn: text('name_bn').notNull(),
  },
  (t) => [uniqueIndex('gu_tenant_code_uq').on(t.tenantId, t.code)],
);

export const inventoryItems = sqliteTable(
  'inventory_items',
  {
    id: id(),
    tenantId: tenantId(),
    fundId: text('fund_id')
      .notNull()
      .references(() => funds.id),
    receiptEntryId: text('receipt_entry_id')
      .notNull()
      .references(() => journalEntries.id), // goods_receipt entry (0-line memo entry if unvalued)
    donorId: text('donor_id').references(() => donors.id),
    description: text('description').notNull(), // "ধান", "গরু", "জমি"
    unitId: text('unit_id')
      .notNull()
      .references(() => goodsUnits.id),
    quantityMilli: integer('quantity_milli').notNull(), // received qty
    remainingMilli: integer('remaining_milli').notNull(), // TRIGGER/APP-managed via movements
    estimatedValue: integer('estimated_value'), // poisha; null = unvalued memo item
    bookValue: integer('book_value').notNull().default(0), // remaining carrying value on ledger
    status: text('status', {
      enum: ['received', 'stored', 'partially_disposed', 'sold', 'distributed', 'written_off'],
    })
      .notNull()
      .default('received'),
    location: text('location'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('ii_tenant_status_idx').on(t.tenantId, t.status),
    check('ii_qty_ck', sql`${t.quantityMilli} > 0 AND ${t.remainingMilli} BETWEEN 0 AND ${t.quantityMilli}`),
    check('ii_value_ck', sql`${t.bookValue} >= 0 AND (${t.estimatedValue} IS NULL OR ${t.estimatedValue} >= 0)`),
  ],
);

export const inventoryMovements = sqliteTable(
  'inventory_movements',
  {
    id: id(),
    tenantId: tenantId(),
    itemId: text('item_id')
      .notNull()
      .references(() => inventoryItems.id),
    type: text('type', { enum: ['store', 'sell', 'distribute', 'write_off'] }).notNull(),
    quantityMilli: integer('quantity_milli').notNull(),
    bookValueOut: integer('book_value_out').notNull().default(0), // carrying value removed
    proceeds: integer('proceeds').notNull().default(0), // cash received (sell only)
    entryId: text('entry_id').references(() => journalEntries.id), // null for 'store'
    note: text('note'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('im_item_idx').on(t.itemId),
    check('im_qty_ck', sql`${t.quantityMilli} >= 0 AND ${t.bookValueOut} >= 0 AND ${t.proceeds} >= 0`),
  ],
);

// ═════════════════════════ INTER-FUND TRANSFERS ═════════════════════════
export const interfundTransfers = sqliteTable(
  'interfund_transfers',
  {
    id: id(),
    tenantId: tenantId(),
    fromFundId: text('from_fund_id')
      .notNull()
      .references(() => funds.id),
    toFundId: text('to_fund_id')
      .notNull()
      .references(() => funds.id),
    fromAccountId: text('from_account_id')
      .notNull()
      .references(() => ledgerAccounts.id), // liquid account in from-fund
    toAccountId: text('to_account_id')
      .notNull()
      .references(() => ledgerAccounts.id), // liquid account in to-fund
    amount: integer('amount').notNull(),
    reason: text('reason').notNull(),
    /**
     * Tamleek / Hilla reference (তামলীক / হীলা): how ownership of Zakat/Miskin money was transferred
     * to an eligible poor person before it may be used for general purposes. MANDATORY (≥ 10 chars)
     * when the source fund is restricted — enforced by trigger `ift_tamleek_required`.
     */
    tamleekNote: text('tamleek_note'),
    /** Optional compressed proof (WebP/PDF ≤ 500KB) — signed tamleek slip, recipient acknowledgement. */
    tamleekAttachmentId: text('tamleek_attachment_id').references((): AnySQLiteColumn => attachments.id),
    /**
     * How the transfer was approved (validated by trigger `ift_approval_rules` at posting):
     *  - 'direct'        : source fund not restricted; inst_admin creates + posts in one step
     *  - 'maker_checker' : restricted source, tenant has ≥ 2 active admins → approver ≠ requester
     *  - 'solo_admin'    : restricted source, tenant has exactly 1 active admin → self-confirmation allowed
     */
    approvalMode: text('approval_mode', { enum: ['direct', 'maker_checker', 'solo_admin'] }),
    status: text('status', { enum: ['pending_approval', 'posted', 'rejected', 'cancelled'] })
      .notNull()
      .default('pending_approval'),
    requestedBy: text('requested_by')
      .notNull()
      .references(() => users.id),
    approvedBy: text('approved_by').references(() => users.id),
    /** Snapshot of active inst_admin count at posting time (evidence for solo_admin mode). */
    adminCountAtApproval: integer('admin_count_at_approval'),
    decisionNote: text('decision_note'),
    entryId: text('entry_id').references(() => journalEntries.id),
    idempotencyKey: text('idempotency_key'),
    createdAt: createdAt(),
    decidedAt: integer('decided_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    index('ift_tenant_status_idx').on(t.tenantId, t.status),
    uniqueIndex('ift_idem_uq').on(t.tenantId, t.idempotencyKey),
    check('ift_amount_ck', sql`${t.amount} > 0`),
    check('ift_funds_ck', sql`${t.fromFundId} <> ${t.toFundId}`),
    uniqueIndex('ift_entry_uq').on(t.entryId), // one posting entry settles at most one transfer
    // trim() alone strips spaces only: also strip tab/LF/CR so whitespace can't pass as text
    check('ift_reason_ck', sql`length(trim(${t.reason}, ${sql.raw(WS_SQL)})) >= 5`),
    check(
      'ift_posted_ck',
      sql`${t.status} <> 'posted' OR (${t.entryId} IS NOT NULL AND ${t.approvedBy} IS NOT NULL AND ${t.approvalMode} IS NOT NULL AND ${t.adminCountAtApproval} IS NOT NULL)`,
    ),
    check(
      'ift_tamleek_len_ck',
      sql`${t.tamleekNote} IS NULL OR length(trim(${t.tamleekNote}, ${sql.raw(WS_SQL)})) >= 10`,
    ),
  ],
);

// ═════════════════════════ ONLINE PAYMENTS ═════════════════════════
export const paymentIntents = sqliteTable(
  'payment_intents',
  {
    id: id(),
    tenantId: tenantId(),
    paymentMethodId: text('payment_method_id')
      .notNull()
      .references(() => paymentMethods.id),
    provider: text('provider', { enum: ['bkash', 'bangla_qr', 'bank'] }).notNull(),
    providerRef: text('provider_ref'), // bKash paymentID / QR reference
    providerTxnId: text('provider_txn_id'), // bKash trxID / bank ref — unique per provider
    amount: integer('amount').notNull(),
    fundId: text('fund_id')
      .notNull()
      .references(() => funds.id),
    headId: text('head_id')
      .notNull()
      .references(() => heads.id),
    subtypeId: text('subtype_id').references(() => headSubtypes.id),
    donorId: text('donor_id').references(() => donors.id),
    pledgeId: text('pledge_id').references(() => pledges.id),
    payerMobile: text('payer_mobile'),
    status: text('status', {
      enum: ['created', 'pending', 'paid', 'failed', 'cancelled', 'expired', 'reconciled'],
    })
      .notNull()
      .default('created'),
    rawPayload: text('raw_payload', { mode: 'json' }),
    entryId: text('entry_id').references(() => journalEntries.id),
    reconciledBy: text('reconciled_by').references(() => users.id), // manual reconciliation
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('pi_provider_txn_uq').on(t.provider, t.providerTxnId),
    uniqueIndex('pi_entry_uq').on(t.entryId),
    index('pi_tenant_status_idx').on(t.tenantId, t.status),
    check('pi_amount_ck', sql`${t.amount} > 0`),
  ],
);

// ═════════════════════════ FILES / AUDIT / FEEDBACK ═════════════════════════
export const donorPaymentReports = sqliteTable(
  'donor_payment_reports',
  {
    id: id(),
    tenantId: tenantId(),
    donorId: text('donor_id').notNull().references(() => donors.id),
    paymentMethodId: text('payment_method_id').notNull().references(() => paymentMethods.id),
    reference: text('reference').notNull(),
    amount: integer('amount').notNull(),
    note: text('note'),
    status: text('status', { enum: ['pending', 'accepted', 'rejected'] }).notNull().default('pending'),
    intentId: text('intent_id').references(() => paymentIntents.id),
    reviewedBy: text('reviewed_by').references(() => users.id),
    reviewedAt: integer('reviewed_at', { mode: 'timestamp_ms' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('donor_report_tenant_status_idx').on(t.tenantId, t.status),
    uniqueIndex('donor_report_reference_uq').on(t.tenantId, t.donorId, t.paymentMethodId, t.reference),
    check('donor_report_amount_ck', sql`${t.amount} > 0`),
    check('donor_report_accepted_ck', sql`(${t.status} = 'accepted') = (${t.intentId} IS NOT NULL)`),
  ],
);

export const attachments = sqliteTable(
  'attachments',
  {
    id: id(),
    tenantId: tenantId(),
    entityType: text('entity_type', {
      enum: ['journal_entry', 'inventory_item', 'interfund_transfer', 'tenant', 'feedback'],
    }).notNull(),
    entityId: text('entity_id').notNull(),
    r2Key: text('r2_key').notNull(), // `${tenantId}/${yyyy}/${mm}/${ulid}.webp`
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    width: integer('width'),
    height: integer('height'),
    uploadedBy: text('uploaded_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('att_entity_idx').on(t.tenantId, t.entityType, t.entityId),
    check('att_size_ck', sql`${t.sizeBytes} > 0 AND ${t.sizeBytes} <= 512000`), // hard cap 500KB
  ],
);

/** Append-only. tenant_id NULL = platform-level action (Super Admin). */
export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: id(),
    tenantId: text('tenant_id').references(() => tenants.id),
    actorUserId: text('actor_user_id').references(() => users.id), // real human
    effectiveUserId: text('effective_user_id').references(() => users.id), // = actor unless impersonating
    actorDonorId: text('actor_donor_id').references(() => donors.id),
    impersonationSessionId: text('impersonation_session_id').references(() => impersonationSessions.id),
    action: text('action').notNull(), // 'entry.post', 'fund.update', 'impersonation.start' ...
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    before: text('before', { mode: 'json' }),
    after: text('after', { mode: 'json' }),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_tenant_time_idx').on(t.tenantId, t.createdAt),
    index('audit_entity_idx').on(t.entityType, t.entityId),
    index('audit_imp_idx').on(t.impersonationSessionId),
  ],
);

export const feedback = sqliteTable(
  'feedback',
  {
    id: id(),
    tenantId: tenantId(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    type: text('type', { enum: ['review', 'feature', 'bug'] }).notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    rating: integer('rating'), // 1–5, reviews only
    status: text('status', { enum: ['open', 'planned', 'in_progress', 'done', 'declined'] })
      .notNull()
      .default('open'),
    adminReply: text('admin_reply'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('fb_status_idx').on(t.status, t.createdAt),
    check('fb_rating_ck', sql`${t.rating} IS NULL OR ${t.rating} BETWEEN 1 AND 5`),
  ],
);

export const feedbackVotes = sqliteTable(
  'feedback_votes',
  {
    feedbackId: text('feedback_id')
      .notNull()
      .references(() => feedback.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.feedbackId, t.userId] })],
);

// ═════════════════════════ PARTIES & LOANS ═════════════════════════
export const parties = sqliteTable(
  'parties',
  {
    id: id(),
    tenantId: tenantId(),
    type: text('type', { enum: PARTY_TYPES }).notNull(),
    name: text('name').notNull(),
    nameBn: text('name_bn'),
    mobile: text('mobile'),
    address: text('address'),
    notes: text('notes'),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('parties_tenant_idx').on(t.tenantId),
    check('parties_type_ck', sql`${t.type} IN ('person','bank','org')`),
  ],
);

export const loans = sqliteTable(
  'loans',
  {
    id: id(),
    tenantId: tenantId(),
    direction: text('direction', { enum: ['borrow', 'lend'] }).notNull(),
    partyId: text('party_id')
      .notNull()
      .references(() => parties.id),
    fundId: text('fund_id')
      .notNull()
      .references(() => funds.id),
    principal: integer('principal').notNull(), // poisha > 0
    repaidAmount: integer('repaid_amount').notNull().default(0), // poisha
    openedOn: text('opened_on').notNull(), // 'YYYY-MM-DD' Asia/Dhaka
    dueOn: text('due_on'), // nullable 'YYYY-MM-DD'
    status: text('status', { enum: ['open', 'settled'] }).notNull().default('open'),
    note: text('note'),
    openEntryId: text('open_entry_id')
      .notNull()
      .references(() => journalEntries.id),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('loans_tenant_party_idx').on(t.tenantId, t.partyId),
    check('loans_principal_ck', sql`${t.principal} > 0`),
    check('loans_repaid_ck', sql`${t.repaidAmount} >= 0 AND ${t.repaidAmount} <= ${t.principal}`),
    check('loans_dir_ck', sql`${t.direction} IN ('borrow','lend')`),
  ],
);

/** Links posted loan_repay / loan_collect (and their reversals) to individual loans. */
export const loanPayments = sqliteTable(
  'loan_payments',
  {
    id: id(),
    tenantId: tenantId(),
    loanId: text('loan_id')
      .notNull()
      .references(() => loans.id),
    entryId: text('entry_id')
      .notNull()
      .references(() => journalEntries.id),
    amount: integer('amount').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('lp_tenant_loan_idx').on(t.tenantId, t.loanId),
    index('lp_entry_idx').on(t.entryId),
    check('lp_amount_ck', sql`${t.amount} <> 0`),
  ],
);

// ═════════════════════════ PLATFORM INTEGRITY ═════════════════════════
/** Platform-level alerts written by the nightly integrity cron; never stores PII or secrets. */
export const integrityAlerts = sqliteTable(
  'integrity_alerts',
  {
    id: id(),
    tenantId: text('tenant_id').references(() => tenants.id),
    check: text('check', { enum: INTEGRITY_CHECK_TYPES }).notNull(),
    details: text('details', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
    resolvedAt: integer('resolved_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    index('ia_unresolved_idx').on(t.resolvedAt, t.createdAt),
    index('ia_tenant_idx').on(t.tenantId),
  ],
);

/** Platform-level nightly integrity cron execution heartbeat; never stores tenant IDs, PII, or secrets. */
export const integrityRuns = sqliteTable(
  'integrity_runs',
  {
    id: id(),
    method: text('method').notNull(),
    status: text('status', { enum: INTEGRITY_RUN_STATUSES }).notNull(),
    scannedTenants: integer('scanned_tenants').notNull().default(0),
    alertsCreated: integer('alerts_created').notNull().default(0),
    lastCursor: text('last_cursor'),
    durationMs: integer('duration_ms'),
    stage: text('stage'),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }).notNull(),
    finishedAt: integer('finished_at', { mode: 'timestamp_ms' }),
  },
  (t) => [index('ir_started_idx').on(t.startedAt)],
);

/** Singleton global platform settings managed by Super Admin (custom APK URL and invite templates). */
export const platformSettings = sqliteTable('platform_settings', {
  id: id(),
  inviteMessageBn: text('invite_message_bn'),
  inviteMessageEn: text('invite_message_en'),
  apkDownloadUrl: text('apk_download_url'),
  updatedBy: text('updated_by').references(() => users.id),
  updatedAt: updatedAt(),
});

// ═════════════════════════ VIEWS ═════════════════════════
/** Per-fund balances derived from the trigger-maintained account balances. */
export const vFundBalances = sqliteView('v_fund_balances', {
  tenantId: text('tenant_id').notNull(),
  fundId: text('fund_id').notNull(),
  liquid: integer('liquid').notNull(),
  inventory: integer('inventory').notNull(),
  payable: integer('payable').notNull(),
  receivable: integer('receivable').notNull(),
}).as(
  sql`SELECT f.tenant_id AS tenant_id, f.id AS fund_id,
        COALESCE(SUM(CASE WHEN a.type IN ('asset_cash','asset_bank','asset_mobile') THEN a.balance END),0) AS liquid,
        COALESCE(SUM(CASE WHEN a.type = 'asset_inventory' THEN a.balance END),0) AS inventory,
        COALESCE(SUM(CASE WHEN a.type = 'liability_loan' THEN -a.balance END),0) AS payable,
        COALESCE(SUM(CASE WHEN a.type = 'asset_receivable' THEN a.balance END),0) AS receivable
      FROM funds f LEFT JOIN ledger_accounts a ON a.fund_id = f.id
      GROUP BY f.tenant_id, f.id`,
);

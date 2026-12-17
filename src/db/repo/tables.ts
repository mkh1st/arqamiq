import * as s from '../schema';

/**
 * Every tenant-owned table (tenant_id NOT NULL). Application code never imports the schema: it names a
 * table through this registry, e.g. tdb.select(tables.funds). A structural test fails when a new table
 * with a tenant_id is added to the schema but not listed here, so none can be forgotten.
 */
export const tables = {
  memberships: s.memberships,
  rolePermissions: s.rolePermissions,
  tenantSlugAliases: s.tenantSlugAliases,
  memberHeadScopes: s.memberHeadScopes,
  impersonationSessions: s.impersonationSessions,
  funds: s.funds,
  heads: s.heads,
  headFunds: s.headFunds,
  headSubtypes: s.headSubtypes,
  paymentMethods: s.paymentMethods,
  ledgerAccounts: s.ledgerAccounts,
  journalEntries: s.journalEntries,
  journalLines: s.journalLines,
  periodLocks: s.periodLocks,
  receiptSequences: s.receiptSequences,
  receipts: s.receipts,
  receiptBooks: s.receiptBooks,
  receiptBookAssignments: s.receiptBookAssignments,
  receiptBookLinks: s.receiptBookLinks,
  donors: s.donors,
  pledges: s.pledges,
  pledgePeriods: s.pledgePeriods,
  pledgeAllocations: s.pledgeAllocations,
  inventoryItems: s.inventoryItems,
  inventoryMovements: s.inventoryMovements,
  interfundTransfers: s.interfundTransfers,
  paymentIntents: s.paymentIntents,
  donorPaymentReports: s.donorPaymentReports,
  attachments: s.attachments,
  feedback: s.feedback,
  parties: s.parties,
  loans: s.loans,
  loanPayments: s.loanPayments,
} as const;

export type TenantTable = (typeof tables)[keyof typeof tables];

/**
 * Tables whose tenant_id is NULLABLE. They cannot be scoped by a plain tenant filter, so they are kept
 * out of the registry on purpose, each with its reason. Anything else with a nullable tenant_id fails the test.
 */
export const EXEMPT_TABLES = {
  goodsUnits: 'Global system units have tenant_id NULL and tenant units have a tenant: needs a dedicated repo function that returns both.',
  auditLogs: 'Platform-level events have no tenant. Written only by the audit writer (P2-S03) and read by dedicated, role-checked functions.',
  integrityAlerts: 'Platform-level Super Admin integrity alerts table with nullable tenant_id, read/written only by src/server/admin/integrity.ts via dedicated repo helpers.',
} as const;

/**
 * Money and approval state. Application code may READ these through tenantDb but never write them:
 * only src/server/ledger services (postEntry, reverse, transfer, goods, pledge, payments) change them,
 * so the posting rules, receipts and approvals cannot be bypassed with a generic insert (AGENT_SKILLS rule 1).
 */
export const LEDGER_OWNED: ReadonlySet<TenantTable> = new Set<TenantTable>([
  tables.journalEntries,
  tables.journalLines,
  tables.ledgerAccounts,
  tables.receipts,
  tables.receiptSequences,
  tables.receiptBookLinks,
  tables.pledgeAllocations,
  tables.interfundTransfers,
  tables.inventoryItems,
  tables.inventoryMovements,
  tables.periodLocks,
  tables.paymentIntents,
  tables.donorPaymentReports,
  tables.impersonationSessions,
  tables.loans,
  tables.loanPayments,
]);

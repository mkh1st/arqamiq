import type { Client } from '@libsql/client';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import * as s from '../schema';
import { withWrite, type Db } from '../write';

export type IntegrityCheckType = (typeof s.INTEGRITY_CHECK_TYPES)[number];
export type IntegrityRunStatus = (typeof s.INTEGRITY_RUN_STATUSES)[number];

export interface IntegrityRunRow {
  id: string;
  method: string;
  status: IntegrityRunStatus;
  scannedTenants: number;
  alertsCreated: number;
  lastCursor: string | null;
  durationMs: number | null;
  stage: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

export interface BalanceDriftRow {
  tenantId: string;
  accountId: string;
  fundId: string;
  type: string;
  key: string;
  cachedBalance: number;
  computedBalance: number;
}

export interface TenantBalanceSumRow {
  tenantId: string;
  accountCount: number;
  totalBalance: number;
}

export interface ReceiptYearSnapshotRow {
  tenantId: string;
  year: number;
  rowCount: number;
  distinctSeqCount: number;
  minSeq: number | null;
  maxSeq: number | null;
  sequenceLastNo: number | null;
}

export interface NewIntegrityAlert {
  tenantId: string | null;
  check: IntegrityCheckType;
  details: Record<string, unknown>;
  createdAt?: Date;
}

export interface ReceiptBookDriftRow {
  tenantId: string;
  bookId: string;
  assignmentId: string | null;
  savedAmount: number;
  currentAmount: number;
}

export async function findReceiptBookDriftForTenants(db: Db, tenantIds: readonly string[]) {
  if (!tenantIds.length) return [];
  const scope = sql.join(tenantIds.map((id) => sql`${id}`), sql`, `);
  return db.all<ReceiptBookDriftRow>(sql`
    WITH returned AS (
      SELECT a.tenant_id, a.book_id, a.id, a.amount_collected,
        COALESCE((SELECT SUM(e.amount)
          FROM journal_entries e
          JOIN payment_methods pm ON pm.id = e.payment_method_id AND pm.tenant_id = e.tenant_id
          WHERE e.tenant_id = a.tenant_id AND (e.receipt_book_assignment_id = a.id OR e.id IN (
            SELECT l.entry_id FROM receipt_book_links l WHERE l.tenant_id = a.tenant_id AND l.assignment_id = a.id
          ))
            AND e.status = 'posted' AND e.type = 'income' AND pm.type = 'cash'
            AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reverses_entry_id = e.id
              AND r.tenant_id = e.tenant_id AND r.status = 'posted')
        ), 0) AS current_amount
      FROM receipt_book_assignments a
      WHERE a.tenant_id IN (${scope}) AND a.status = 'returned'
    ), book_totals AS (
      SELECT b.tenant_id, b.id, b.total_collected_amount,
        COALESCE(SUM(a.amount_collected), 0) AS returned_total
      FROM receipt_books b LEFT JOIN returned a ON a.tenant_id = b.tenant_id AND a.book_id = b.id
      WHERE b.tenant_id IN (${scope})
      GROUP BY b.tenant_id, b.id
    )
    SELECT tenant_id AS tenantId, book_id AS bookId, id AS assignmentId,
      amount_collected AS savedAmount, current_amount AS currentAmount
    FROM returned WHERE amount_collected <> current_amount
    UNION ALL
    SELECT tenant_id, id, NULL, total_collected_amount, returned_total
    FROM book_totals WHERE total_collected_amount <> returned_total
  `);
}

/**
 * Cursor-paginates tenant IDs in deterministic primary-key order so cross-tenant
 * platform jobs never load unbounded tenant lists into memory or timeout.
 */
export async function listTenantIdsBatch(
  db: Db,
  afterId: string | null,
  limit: number,
): Promise<string[]> {
  const rows = await db
    .select({ id: s.tenants.id })
    .from(s.tenants)
    .where(afterId ? gt(s.tenants.id, afterId) : undefined)
    .orderBy(asc(s.tenants.id))
    .limit(limit);
  return rows.map((r) => r.id);
}

/**
 * Finds accounts for `tenantIds` whose cached `ledger_accounts.balance` differs from
 * `COALESCE(SUM(journal_lines.debit - journal_lines.credit), 0)` across posted entries.
 */
export async function findBalanceDriftForTenants(
  db: Db,
  tenantIds: readonly string[],
): Promise<BalanceDriftRow[]> {
  if (tenantIds.length === 0) return [];
  const computedExpr = sql<number>`COALESCE(SUM(CASE WHEN ${s.journalEntries.id} IS NOT NULL THEN ${s.journalLines.debit} - ${s.journalLines.credit} ELSE 0 END), 0)`;
  const rows = await db
    .select({
      tenantId: s.ledgerAccounts.tenantId,
      accountId: s.ledgerAccounts.id,
      fundId: s.ledgerAccounts.fundId,
      type: s.ledgerAccounts.type,
      key: s.ledgerAccounts.key,
      cachedBalance: s.ledgerAccounts.balance,
      computedBalance: computedExpr,
    })
    .from(s.ledgerAccounts)
    .leftJoin(
      s.journalLines,
      and(
        eq(s.journalLines.accountId, s.ledgerAccounts.id),
        eq(s.journalLines.tenantId, s.ledgerAccounts.tenantId),
      ),
    )
    .leftJoin(
      s.journalEntries,
      and(
        eq(s.journalEntries.id, s.journalLines.entryId),
        eq(s.journalEntries.tenantId, s.ledgerAccounts.tenantId),
        eq(s.journalEntries.status, 'posted'),
      ),
    )
    .where(inArray(s.ledgerAccounts.tenantId, [...tenantIds]))
    .groupBy(s.ledgerAccounts.id)
    .having(sql`${s.ledgerAccounts.balance} <> ${computedExpr}`)
    .orderBy(asc(s.ledgerAccounts.tenantId), asc(s.ledgerAccounts.id));

  return rows.map((r) => ({
    ...r,
    cachedBalance: Number(r.cachedBalance),
    computedBalance: Number(r.computedBalance),
  }));
}

/**
 * Finds tenants in `tenantIds` whose total balance across all `ledger_accounts` is non-zero.
 */
export async function findTrialBalanceViolationsForTenants(
  db: Db,
  tenantIds: readonly string[],
): Promise<TenantBalanceSumRow[]> {
  if (tenantIds.length === 0) return [];
  const totalExpr = sql<number>`COALESCE(SUM(${s.ledgerAccounts.balance}), 0)`;
  const rows = await db
    .select({
      tenantId: s.ledgerAccounts.tenantId,
      accountCount: sql<number>`COUNT(*)`,
      totalBalance: totalExpr,
    })
    .from(s.ledgerAccounts)
    .where(inArray(s.ledgerAccounts.tenantId, [...tenantIds]))
    .groupBy(s.ledgerAccounts.tenantId)
    .having(sql`${totalExpr} <> 0`)
    .orderBy(asc(s.ledgerAccounts.tenantId));

  return rows.map((r) => ({
    tenantId: r.tenantId,
    accountCount: Number(r.accountCount),
    totalBalance: Number(r.totalBalance),
  }));
}

/**
 * Finds tenants in `tenantIds` whose `equity_interfund` accounts do not sum to zero.
 */
export async function findInterfundViolationsForTenants(
  db: Db,
  tenantIds: readonly string[],
): Promise<TenantBalanceSumRow[]> {
  if (tenantIds.length === 0) return [];
  const totalExpr = sql<number>`COALESCE(SUM(${s.ledgerAccounts.balance}), 0)`;
  const rows = await db
    .select({
      tenantId: s.ledgerAccounts.tenantId,
      accountCount: sql<number>`COUNT(*)`,
      totalBalance: totalExpr,
    })
    .from(s.ledgerAccounts)
    .where(
      and(
        inArray(s.ledgerAccounts.tenantId, [...tenantIds]),
        eq(s.ledgerAccounts.type, 'equity_interfund'),
      ),
    )
    .groupBy(s.ledgerAccounts.tenantId)
    .having(sql`${totalExpr} <> 0`)
    .orderBy(asc(s.ledgerAccounts.tenantId));

  return rows.map((r) => ({
    tenantId: r.tenantId,
    accountCount: Number(r.accountCount),
    totalBalance: Number(r.totalBalance),
  }));
}

/**
 * Reads receipt counts and counters in one statement so they share a snapshot.
 */
export async function listReceiptYearSnapshotsForTenants(
  db: Db,
  tenantIds: readonly string[],
): Promise<ReceiptYearSnapshotRow[]> {
  if (tenantIds.length === 0) return [];
  const bucketYearExpr = sql<number>`CASE WHEN EXISTS (
    SELECT 1 FROM ${s.receiptSequences} rs0
    WHERE rs0.tenant_id = ${s.receipts.tenantId} AND rs0.year = 0
  ) THEN 0 ELSE ${s.receipts.year} END`;

  const aggregates = db
    .select({
      tenantId: s.receipts.tenantId,
      year: bucketYearExpr.mapWith(Number).as('agg_year'),
      rowCount: sql<number>`COUNT(*)`.as('row_count'),
      distinctSeqCount: sql<number>`COUNT(DISTINCT ${s.receipts.seq})`.as('distinct_seq_count'),
      minSeq: sql<number | null>`MIN(${s.receipts.seq})`.as('min_seq'),
      maxSeq: sql<number | null>`MAX(${s.receipts.seq})`.as('max_seq'),
    })
    .from(s.receipts)
    .where(inArray(s.receipts.tenantId, [...tenantIds]))
    .groupBy(s.receipts.tenantId, bucketYearExpr)
    .as('receipt_aggregates');
  const sequences = db
    .select({
      tenantId: s.receiptSequences.tenantId,
      year: s.receiptSequences.year,
      lastNo: s.receiptSequences.lastNo,
    })
    .from(s.receiptSequences)
    .where(
      and(
        inArray(s.receiptSequences.tenantId, [...tenantIds]),
        sql`(${s.receiptSequences.year} = 0 OR NOT EXISTS (
          SELECT 1 FROM ${s.receiptSequences} rs0
          WHERE rs0.tenant_id = ${s.receiptSequences.tenantId} AND rs0.year = 0
        ))`,
      ),
    )
    .as('receipt_counters');

  const tenantId = sql<string>`COALESCE(${aggregates.tenantId}, ${sequences.tenantId})`;
  const year = sql<number>`COALESCE(${aggregates.year}, ${sequences.year})`.mapWith(Number);
  return db
    .select({
      tenantId,
      year,
      rowCount: sql<number>`COALESCE(${aggregates.rowCount}, 0)`.mapWith(Number),
      distinctSeqCount: sql<number>`COALESCE(${aggregates.distinctSeqCount}, 0)`.mapWith(Number),
      minSeq: sql<number | null>`${aggregates.minSeq}`.mapWith(Number),
      maxSeq: sql<number | null>`${aggregates.maxSeq}`.mapWith(Number),
      sequenceLastNo: sequences.lastNo,
    })
    .from(aggregates)
    .fullJoin(sequences, and(eq(aggregates.tenantId, sequences.tenantId), eq(aggregates.year, sequences.year)))
    .orderBy(asc(tenantId), asc(year));
}

/**
 * Inserts platform integrity alerts inside a write transaction (`withWrite`).
 */
export async function insertIntegrityAlerts(
  client: Client,
  alerts: readonly NewIntegrityAlert[],
): Promise<number> {
  if (alerts.length === 0) return 0;
  return withWrite(client, async (tx) => {
    const CHUNK_SIZE = 100;
    for (let i = 0; i < alerts.length; i += CHUNK_SIZE) {
      const chunk = alerts.slice(i, i + CHUNK_SIZE);
      await tx.insert(s.integrityAlerts).values(
        chunk.map((a) => ({
          tenantId: a.tenantId,
          check: a.check,
          details: a.details,
          createdAt: a.createdAt,
        })),
      );
    }
    return alerts.length;
  });
}

/** Records the start of an integrity cron invocation in `integrity_runs`. */
export async function recordIntegrityRunStart(
  client: Client,
  run: { id: string; method: string; startedAt: Date },
): Promise<void> {
  await withWrite(client, async (tx) => {
    await tx.insert(s.integrityRuns).values({
      id: run.id,
      method: run.method,
      status: 'running',
      scannedTenants: 0,
      alertsCreated: 0,
      startedAt: run.startedAt,
    });
  });
}

/** Updates an `integrity_runs` heartbeat row when a run finishes (completed, partial, or failed). */
export async function recordIntegrityRunFinish(
  client: Client,
  id: string,
  patch: {
    status: Exclude<IntegrityRunStatus, 'running'>;
    scannedTenants: number;
    alertsCreated: number;
    lastCursor: string | null;
    durationMs: number;
    stage?: string | null;
    finishedAt: Date;
  },
): Promise<void> {
  await withWrite(client, async (tx) => {
    await tx
      .update(s.integrityRuns)
      .set({
        status: patch.status,
        scannedTenants: patch.scannedTenants,
        alertsCreated: patch.alertsCreated,
        lastCursor: patch.lastCursor,
        durationMs: patch.durationMs,
        stage: patch.stage ?? null,
        finishedAt: patch.finishedAt,
      })
      .where(eq(s.integrityRuns.id, id));
  });
}

/** Reads the latest cron invocation and latest completed run for `/admin/health`. */
export async function readLatestIntegrityRuns(db: Db): Promise<{
  latest: IntegrityRunRow | null;
  latestCompleted: IntegrityRunRow | null;
}> {
  const [latestRows, completedRows] = await Promise.all([
    db
      .select()
      .from(s.integrityRuns)
      .orderBy(desc(s.integrityRuns.startedAt), desc(s.integrityRuns.id))
      .limit(1),
    db
      .select()
      .from(s.integrityRuns)
      .where(eq(s.integrityRuns.status, 'completed'))
      .orderBy(desc(s.integrityRuns.finishedAt), desc(s.integrityRuns.id))
      .limit(1),
  ]);
  return {
    latest: latestRows[0] ?? null,
    latestCompleted: completedRows[0] ?? null,
  };
}

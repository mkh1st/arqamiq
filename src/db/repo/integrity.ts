import type { Client } from '@libsql/client';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import * as s from '../schema';
import { withWrite, type Db } from '../write';

export type IntegrityCheckType = (typeof s.INTEGRITY_CHECK_TYPES)[number];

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

export interface ReceiptYearAggregateRow {
  tenantId: string;
  year: number;
  rowCount: number;
  distinctSeqCount: number;
  minSeq: number | null;
  maxSeq: number | null;
}

export interface ReceiptSequenceRow {
  tenantId: string;
  year: number;
  lastNo: number;
}

export interface NewIntegrityAlert {
  tenantId: string | null;
  check: IntegrityCheckType;
  details: Record<string, unknown>;
  createdAt?: Date;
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
 * Computes per-(tenant, year) receipt sequence counts and bounds for gap verification.
 */
export async function findReceiptAggregatesForTenants(
  db: Db,
  tenantIds: readonly string[],
): Promise<ReceiptYearAggregateRow[]> {
  if (tenantIds.length === 0) return [];
  const rows = await db
    .select({
      tenantId: s.receipts.tenantId,
      year: s.receipts.year,
      rowCount: sql<number>`COUNT(*)`,
      distinctSeqCount: sql<number>`COUNT(DISTINCT ${s.receipts.seq})`,
      minSeq: sql<number | null>`MIN(${s.receipts.seq})`,
      maxSeq: sql<number | null>`MAX(${s.receipts.seq})`,
    })
    .from(s.receipts)
    .where(inArray(s.receipts.tenantId, [...tenantIds]))
    .groupBy(s.receipts.tenantId, s.receipts.year)
    .orderBy(asc(s.receipts.tenantId), asc(s.receipts.year));

  return rows.map((r) => ({
    tenantId: r.tenantId,
    year: Number(r.year),
    rowCount: Number(r.rowCount),
    distinctSeqCount: Number(r.distinctSeqCount),
    minSeq: r.minSeq === null ? null : Number(r.minSeq),
    maxSeq: r.maxSeq === null ? null : Number(r.maxSeq),
  }));
}

/**
 * Lists `receipt_sequences` rows for `tenantIds`.
 */
export async function listReceiptSequencesForTenants(
  db: Db,
  tenantIds: readonly string[],
): Promise<ReceiptSequenceRow[]> {
  if (tenantIds.length === 0) return [];
  const rows = await db
    .select({
      tenantId: s.receiptSequences.tenantId,
      year: s.receiptSequences.year,
      lastNo: s.receiptSequences.lastNo,
    })
    .from(s.receiptSequences)
    .where(inArray(s.receiptSequences.tenantId, [...tenantIds]))
    .orderBy(asc(s.receiptSequences.tenantId), asc(s.receiptSequences.year));

  return rows.map((r) => ({
    tenantId: r.tenantId,
    year: Number(r.year),
    lastNo: Number(r.lastNo),
  }));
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

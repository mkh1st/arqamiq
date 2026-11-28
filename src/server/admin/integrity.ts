import { timingSafeEqual } from 'node:crypto';
import {
  findBalanceDriftForTenants,
  findInterfundViolationsForTenants,
  findReceiptAggregatesForTenants,
  findTrialBalanceViolationsForTenants,
  insertIntegrityAlerts,
  listReceiptSequencesForTenants,
  listTenantIdsBatch,
  type BalanceDriftRow,
  type IntegrityCheckType,
  type NewIntegrityAlert,
  type ReceiptSequenceRow,
  type ReceiptYearAggregateRow,
  type TenantDbDeps,
} from '@/db/repo';

const DEFAULT_TENANT_BATCH_SIZE = 50;
const MAX_DRIFT_DETAILS_ACCOUNTS = 50;

export interface RunIntegrityChecksOptions {
  now?: Date;
  tenantBatchSize?: number;
}

export interface IntegrityCheckSummary {
  scannedTenants: number;
  alertsCreated: number;
  checksFailedByType: Record<IntegrityCheckType, number>;
}

interface ReceiptGapDetail {
  year: number;
  rowCount: number;
  distinctSeqCount: number;
  minSeq: number | null;
  maxSeq: number | null;
  sequenceLastNo: number | null;
}

function emptyChecksFailedByType(): Record<IntegrityCheckType, number> {
  return {
    balance_drift: 0,
    trial_balance: 0,
    interfund_nonzero: 0,
    receipt_gap: 0,
  };
}

function collectReceiptGaps(
  tenantIds: readonly string[],
  aggregates: readonly ReceiptYearAggregateRow[],
  sequences: readonly ReceiptSequenceRow[],
): Map<string, ReceiptGapDetail[]> {
  const aggByTenant = new Map<string, Map<number, ReceiptYearAggregateRow>>();
  for (const row of aggregates) {
    let byYear = aggByTenant.get(row.tenantId);
    if (!byYear) {
      byYear = new Map();
      aggByTenant.set(row.tenantId, byYear);
    }
    byYear.set(row.year, row);
  }

  const seqByTenant = new Map<string, Map<number, number>>();
  for (const row of sequences) {
    let byYear = seqByTenant.get(row.tenantId);
    if (!byYear) {
      byYear = new Map();
      seqByTenant.set(row.tenantId, byYear);
    }
    byYear.set(row.year, row.lastNo);
  }

  const gapsByTenant = new Map<string, ReceiptGapDetail[]>();
  for (const tenantId of tenantIds) {
    const aggMap = aggByTenant.get(tenantId);
    const seqMap = seqByTenant.get(tenantId);
    if (!aggMap && !seqMap) continue;

    const years = new Set<number>([
      ...(aggMap ? aggMap.keys() : []),
      ...(seqMap ? seqMap.keys() : []),
    ]);
    const sortedYears = [...years].sort((a, b) => a - b);
    const gaps: ReceiptGapDetail[] = [];

    for (const year of sortedYears) {
      const agg = aggMap?.get(year);
      const sequenceLastNo = seqMap?.get(year) ?? null;
      const rowCount = agg?.rowCount ?? 0;
      const distinctSeqCount = agg?.distinctSeqCount ?? 0;
      const minSeq = agg?.minSeq ?? null;
      const maxSeq = agg?.maxSeq ?? null;

      const hasGap =
        rowCount === 0
          ? sequenceLastNo !== null && sequenceLastNo !== 0
          : minSeq !== 1 ||
            maxSeq !== rowCount ||
            distinctSeqCount !== maxSeq ||
            (sequenceLastNo !== null && sequenceLastNo !== maxSeq);

      if (hasGap) {
        gaps.push({
          year,
          rowCount,
          distinctSeqCount,
          minSeq,
          maxSeq,
          sequenceLastNo,
        });
      }
    }

    if (gaps.length > 0) {
      gapsByTenant.set(tenantId, gaps);
    }
  }

  return gapsByTenant;
}

function groupDriftsByTenant(rows: readonly BalanceDriftRow[]): Map<string, BalanceDriftRow[]> {
  const grouped = new Map<string, BalanceDriftRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.tenantId);
    if (list) {
      list.push(row);
    } else {
      grouped.set(row.tenantId, [row]);
    }
  }
  return grouped;
}

/**
 * Scans all tenants in deterministic ID batches for the four accounting invariants:
 *  1. `balance_drift`: cached `ledger_accounts.balance` matches posted `journal_lines` sums
 *  2. `trial_balance`: sum of all `ledger_accounts.balance` per tenant is 0
 *  3. `interfund_nonzero`: sum of `equity_interfund` account balances per tenant is 0
 *  4. `receipt_gap`: per-(tenant, year) receipt sequences are gapless `1..COUNT(*)` and match `receipt_sequences`
 *
 * Violations are recorded in `integrity_alerts` with non-PII technical metadata only.
 */
export async function runIntegrityChecks(
  deps: TenantDbDeps,
  opts?: RunIntegrityChecksOptions,
): Promise<IntegrityCheckSummary> {
  const now = opts?.now ?? new Date();
  const batchSize = Math.max(1, Math.floor(opts?.tenantBatchSize ?? DEFAULT_TENANT_BATCH_SIZE));

  let scannedTenants = 0;
  let alertsCreated = 0;
  const checksFailedByType = emptyChecksFailedByType();
  let cursor: string | null = null;

  while (true) {
    const tenantIds = await listTenantIdsBatch(deps.db, cursor, batchSize);
    if (tenantIds.length === 0) break;

    scannedTenants += tenantIds.length;
    cursor = tenantIds[tenantIds.length - 1]!;

    const [drifts, trialViolations, interfundViolations, receiptAggs, receiptSeqs] =
      await Promise.all([
        findBalanceDriftForTenants(deps.db, tenantIds),
        findTrialBalanceViolationsForTenants(deps.db, tenantIds),
        findInterfundViolationsForTenants(deps.db, tenantIds),
        findReceiptAggregatesForTenants(deps.db, tenantIds),
        listReceiptSequencesForTenants(deps.db, tenantIds),
      ]);

    const batchAlerts: NewIntegrityAlert[] = [];

    const driftsByTenant = groupDriftsByTenant(drifts);
    for (const [tenantId, rows] of driftsByTenant) {
      checksFailedByType.balance_drift += 1;
      batchAlerts.push({
        tenantId,
        check: 'balance_drift',
        createdAt: now,
        details: {
          driftCount: rows.length,
          accounts: rows.slice(0, MAX_DRIFT_DETAILS_ACCOUNTS).map((r) => ({
            accountId: r.accountId,
            fundId: r.fundId,
            type: r.type,
            key: r.key,
            cachedBalance: r.cachedBalance,
            computedBalance: r.computedBalance,
            diff: r.cachedBalance - r.computedBalance,
          })),
        },
      });
    }

    for (const row of trialViolations) {
      checksFailedByType.trial_balance += 1;
      batchAlerts.push({
        tenantId: row.tenantId,
        check: 'trial_balance',
        createdAt: now,
        details: {
          accountCount: row.accountCount,
          sumBalance: row.totalBalance,
          diff: row.totalBalance,
        },
      });
    }

    for (const row of interfundViolations) {
      checksFailedByType.interfund_nonzero += 1;
      batchAlerts.push({
        tenantId: row.tenantId,
        check: 'interfund_nonzero',
        createdAt: now,
        details: {
          accountCount: row.accountCount,
          sumBalance: row.totalBalance,
          diff: row.totalBalance,
        },
      });
    }

    const receiptGapsByTenant = collectReceiptGaps(tenantIds, receiptAggs, receiptSeqs);
    for (const [tenantId, gaps] of receiptGapsByTenant) {
      checksFailedByType.receipt_gap += 1;
      batchAlerts.push({
        tenantId,
        check: 'receipt_gap',
        createdAt: now,
        details: {
          gapCount: gaps.length,
          years: gaps,
        },
      });
    }

    if (batchAlerts.length > 0) {
      alertsCreated += await insertIntegrityAlerts(deps.client, batchAlerts);
    }
  }

  return {
    scannedTenants,
    alertsCreated,
    checksFailedByType,
  };
}

/**
 * Constant-time verification of `Authorization: Bearer <CRON_SECRET>`.
 * Fails closed when `CRON_SECRET` is unset or empty.
 */
export function isAuthorizedCronRequest(
  req: Request,
  expectedSecret: string | undefined,
): boolean {
  if (!expectedSecret || expectedSecret.length === 0) return false;
  const authHeader = req.headers.get('authorization');
  if (!authHeader) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match?.[1]) return false;

  const provided = Buffer.from(match[1], 'utf8');
  const expected = Buffer.from(expectedSecret, 'utf8');
  if (provided.byteLength !== expected.byteLength) return false;
  return timingSafeEqual(provided, expected);
}

/**
 * Handles `GET` / `POST` requests for `/api/cron/integrity`.
 * Never logs tenant identifiers, amounts, or secrets.
 */
export async function handleIntegrityCron(
  req: Request,
  getDeps: () => TenantDbDeps,
  env: Record<string, string | undefined> = process.env,
): Promise<Response> {
  if (!isAuthorizedCronRequest(req, env.CRON_SECRET)) {
    return Response.json({ ok: false, code: 'UNAUTHORIZED' }, { status: 401 });
  }

  let deps: TenantDbDeps;
  try {
    deps = getDeps();
  } catch (err) {
    console.error({
      action: 'cron.integrity.db',
      error: err instanceof Error ? err.message : String(err),
    });
    return Response.json({ ok: false, code: 'SERVER_ERROR' }, { status: 503 });
  }

  try {
    const summary = await runIntegrityChecks(deps);
    return Response.json({ ok: true, data: summary }, { status: 200 });
  } catch (err) {
    console.error({
      action: 'cron.integrity.run',
      error: err instanceof Error ? err.message : String(err),
    });
    return Response.json({ ok: false, code: 'SERVER_ERROR' }, { status: 500 });
  }
}

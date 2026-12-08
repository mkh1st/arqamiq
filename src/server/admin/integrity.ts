import { timingSafeEqual } from 'node:crypto';
import { ulid } from '@/lib/ulid';
import {
  findBalanceDriftForTenants,
  findInterfundViolationsForTenants,
  findReceiptBookDriftForTenants,
  findTrialBalanceViolationsForTenants,
  insertIntegrityAlerts,
  listReceiptYearSnapshotsForTenants,
  listTenantIdsBatch,
  recordIntegrityRunFinish,
  recordIntegrityRunStart,
  type BalanceDriftRow,
  type IntegrityCheckType,
  type IntegrityRunRow,
  type NewIntegrityAlert,
  type ReceiptYearSnapshotRow,
  type TenantDbDeps,
} from '@/db/repo';

const DEFAULT_TENANT_BATCH_SIZE = 50;
const MAX_DRIFT_DETAILS_ACCOUNTS = 50;
const DEFAULT_CRON_MAX_DURATION_MS = 45_000;
const DEFAULT_CRON_MAX_AGE_HOURS = 26;

export interface RunIntegrityChecksOptions {
  now?: Date;
  tenantBatchSize?: number;
  startAfterCursor?: string | null;
  maxDurationMs?: number;
}

export interface IntegrityCheckSummary {
  scannedTenants: number;
  alertsCreated: number;
  checksFailedByType: Record<IntegrityCheckType, number>;
  completed: boolean;
  nextCursor: string | null;
}

export interface CronHealthStatus {
  status: 'ok' | 'missed' | 'partial' | 'failed';
  latest: IntegrityRunRow | null;
  latestCompleted: IntegrityRunRow | null;
  hoursSinceCompleted: number | null;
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
    receipt_book_drift: 0,
  };
}

function collectReceiptGaps(rows: readonly ReceiptYearSnapshotRow[]): Map<string, ReceiptGapDetail[]> {
  const gapsByTenant = new Map<string, ReceiptGapDetail[]>();
  for (const { tenantId, ...detail } of rows) {
    const { rowCount, distinctSeqCount, minSeq, maxSeq, sequenceLastNo } = detail;
    const hasGap =
      rowCount === 0
        ? sequenceLastNo !== null && sequenceLastNo !== 0
        : minSeq !== 1 ||
          maxSeq !== rowCount ||
          distinctSeqCount !== maxSeq ||
          (sequenceLastNo !== null && sequenceLastNo !== maxSeq);
    if (!hasGap) continue;

    const gaps = gapsByTenant.get(tenantId);
    if (gaps) gaps.push(detail);
    else gapsByTenant.set(tenantId, [detail]);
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
 * Scans all tenants in deterministic ID batches for the accounting invariants:
 *  1. `balance_drift`: cached `ledger_accounts.balance` matches posted `journal_lines` sums
 *  2. `trial_balance`: sum of all `ledger_accounts.balance` per tenant is 0
 *  3. `interfund_nonzero`: sum of `equity_interfund` account balances per tenant is 0
 *  4. `receipt_gap`: per-(tenant, year) receipt sequences are gapless `1..COUNT(*)` and match `receipt_sequences`
 *  5. `receipt_book_drift`: returned receipt book amounts match the journal and the book totals
 *
 * Violations are recorded in `integrity_alerts` with non-PII technical metadata only.
 */
export async function runIntegrityChecks(
  deps: TenantDbDeps,
  opts?: RunIntegrityChecksOptions,
): Promise<IntegrityCheckSummary> {
  const now = opts?.now ?? new Date();
  const batchSize = Math.max(1, Math.floor(opts?.tenantBatchSize ?? DEFAULT_TENANT_BATCH_SIZE));
  const maxDurationMs = opts?.maxDurationMs;
  const started = performance.now();

  let scannedTenants = 0;
  let alertsCreated = 0;
  const checksFailedByType = emptyChecksFailedByType();
  let cursor: string | null = opts?.startAfterCursor ?? null;
  let completed = true;
  let nextCursor: string | null = null;

  while (true) {
    const tenantIds = await listTenantIdsBatch(deps.db, cursor, batchSize);
    if (tenantIds.length === 0) break;

    scannedTenants += tenantIds.length;
    cursor = tenantIds[tenantIds.length - 1]!;

    const [drifts, trialViolations, interfundViolations, receiptSnapshots, bookDrifts] =
      await Promise.all([
        findBalanceDriftForTenants(deps.db, tenantIds),
        findTrialBalanceViolationsForTenants(deps.db, tenantIds),
        findInterfundViolationsForTenants(deps.db, tenantIds),
        listReceiptYearSnapshotsForTenants(deps.db, tenantIds),
        findReceiptBookDriftForTenants(deps.db, tenantIds),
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

    const receiptGapsByTenant = collectReceiptGaps(receiptSnapshots);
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

    const bookDriftsByTenant = new Map<string, typeof bookDrifts>();
    for (const drift of bookDrifts) {
      const rows = bookDriftsByTenant.get(drift.tenantId) ?? [];
      rows.push(drift);
      bookDriftsByTenant.set(drift.tenantId, rows);
    }
    for (const [tenantId, rows] of bookDriftsByTenant) {
      checksFailedByType.receipt_book_drift += 1;
      batchAlerts.push({
        tenantId, check: 'receipt_book_drift', createdAt: now,
        details: { driftCount: rows.length, books: rows.slice(0, MAX_DRIFT_DETAILS_ACCOUNTS) },
      });
    }

    if (batchAlerts.length > 0) {
      alertsCreated += await insertIntegrityAlerts(deps.client, batchAlerts);
    }

    if (maxDurationMs !== undefined && performance.now() - started >= maxDurationMs) {
      const remaining = await listTenantIdsBatch(deps.db, cursor, 1);
      if (remaining.length > 0) {
        completed = false;
        nextCursor = cursor;
        break;
      }
    }
  }

  return {
    scannedTenants,
    alertsCreated,
    checksFailedByType,
    completed,
    nextCursor,
  };
}

/**
 * Evaluates platform cron heartbeat health for `/admin/health`.
 */
export function evaluateCronHealth(
  runs: { latest: IntegrityRunRow | null; latestCompleted: IntegrityRunRow | null },
  now: Date = new Date(),
  maxAgeHours: number = DEFAULT_CRON_MAX_AGE_HOURS,
): CronHealthStatus {
  const hoursSinceCompleted = runs.latestCompleted?.finishedAt
    ? Math.max(0, Math.round(((now.getTime() - runs.latestCompleted.finishedAt.getTime()) / 3_600_000) * 10) / 10)
    : null;

  if (!runs.latest) {
    return { status: 'missed', latest: null, latestCompleted: null, hoursSinceCompleted: null };
  }
  if (runs.latest.status === 'failed') {
    return { status: 'failed', ...runs, hoursSinceCompleted };
  }
  if (runs.latest.status === 'partial') {
    return { status: 'partial', ...runs, hoursSinceCompleted };
  }
  if (hoursSinceCompleted === null || hoursSinceCompleted > maxAgeHours) {
    return { status: 'missed', ...runs, hoursSinceCompleted };
  }
  return { status: 'ok', ...runs, hoursSinceCompleted };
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

function readCursorParam(req: Request): string | null {
  try {
    const raw = new URL(req.url).searchParams.get('cursor')?.trim() ?? '';
    return raw.length > 0 && raw.length <= 64 ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Handles `GET` / `POST` requests for `/api/cron/integrity`.
 * Never logs tenant identifiers, amounts, or secrets.
 */
export async function handleIntegrityCron(
  req: Request,
  getDeps: () => TenantDbDeps,
  env: Record<string, string | undefined> = process.env,
  opts?: { maxDurationMs?: number; tenantBatchSize?: number; now?: Date },
): Promise<Response> {
  if (!isAuthorizedCronRequest(req, env.CRON_SECRET)) {
    return Response.json({ ok: false, code: 'UNAUTHORIZED' }, { status: 401 });
  }

  const startedAtDate = opts?.now ?? new Date();
  const run = { runId: ulid(), method: req.method, startedAt: startedAtDate.toISOString() };
  const started = performance.now();
  const durationMs = () => Math.round(performance.now() - started);
  console.info({ action: 'cron.integrity.started', ...run });

  let deps: TenantDbDeps;
  try {
    deps = getDeps();
  } catch {
    console.error({
      action: 'cron.integrity.failed', ...run, stage: 'database', durationMs: durationMs(),
    });
    return Response.json({ ok: false, code: 'SERVER_ERROR' }, { status: 503 });
  }

  const startAfterCursor = readCursorParam(req);
  await recordIntegrityRunStart(deps.client, { id: run.runId, method: req.method, startedAt: startedAtDate }).catch(() => {});

  try {
    const summary = await runIntegrityChecks(deps, {
      now: startedAtDate,
      startAfterCursor,
      maxDurationMs: opts?.maxDurationMs ?? DEFAULT_CRON_MAX_DURATION_MS,
      tenantBatchSize: opts?.tenantBatchSize,
    });
    const elapsed = durationMs();
    const status = summary.completed ? 'completed' : 'partial';
    await recordIntegrityRunFinish(deps.client, run.runId, {
      status,
      scannedTenants: summary.scannedTenants,
      alertsCreated: summary.alertsCreated,
      lastCursor: summary.nextCursor,
      durationMs: elapsed,
      finishedAt: new Date(),
    }).catch(() => {});
    console.info({ action: 'cron.integrity.completed', ...run, ...summary, durationMs: elapsed });
    return Response.json({ ok: true, data: summary }, { status: 200 });
  } catch {
    const elapsed = durationMs();
    await recordIntegrityRunFinish(deps.client, run.runId, {
      status: 'failed',
      scannedTenants: 0,
      alertsCreated: 0,
      lastCursor: startAfterCursor,
      durationMs: elapsed,
      stage: 'scan',
      finishedAt: new Date(),
    }).catch(() => {});
    console.error({
      action: 'cron.integrity.failed', ...run, stage: 'scan', durationMs: elapsed,
    });
    return Response.json({ ok: false, code: 'SERVER_ERROR' }, { status: 500 });
  }
}

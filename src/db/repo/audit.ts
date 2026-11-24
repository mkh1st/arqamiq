import * as s from '../schema';
import type { Db } from '../write';

/** One audit_logs row as the repo stores it. Built by src/server/audit.ts, which redacts secrets first. */
export interface AuditRow {
  tenantId: string | null;
  actorUserId: string | null;
  effectiveUserId: string | null;
  impersonationSessionId: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  before: unknown;
  after: unknown;
  ipAddress: string | null;
  userAgent: string | null;
}

/** Append one row (the table is append-only by trigger I14). `d` is the caller's transaction or the plain db. */
export async function insertAuditRow(d: Db, row: AuditRow): Promise<void> {
  await d.insert(s.auditLogs).values(row);
}

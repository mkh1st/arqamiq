import { and, desc, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';
import * as s from '../schema';
import type { Db } from '../write';

/** One audit_logs row as the repo stores it. Built by src/server/audit.ts, which redacts secrets first. */
export interface AuditRow {
  tenantId: string | null;
  actorUserId: string | null;
  effectiveUserId: string | null;
  actorDonorId?: string | null;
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
  await d.insert(s.auditLogs).values({ ...row, actorDonorId: row.actorDonorId ?? null });
}

export interface AuditFilters {
  actor?: string;
  action?: string;
  entityId?: string;
  from?: Date;
  through?: Date;
  cursor?: string;
}

function profileValues(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const fields = value as Record<string, unknown>;
  return Object.fromEntries(
    ['name', 'nameBn', 'mobile', 'address', 'slug', 'logoReference'].flatMap((key) => {
      const field = fields[key];
      return typeof field === 'string' || field === null ? [[key, field]] : [];
    }),
  );
}

export async function listTenantAuditActions(d: Db, tenantId: string): Promise<string[]> {
  const log = s.auditLogs;
  const rows = await d.selectDistinct({ action: log.action }).from(log)
    .where(eq(log.tenantId, tenantId)).orderBy(log.action);
  return rows.map((row) => row.action);
}

export const AUDIT_PAGE_SIZE = 30;

export async function listTenantAudit(d: Db, tenantId: string, filters: AuditFilters) {
  const log = s.auditLogs;
  const tenant = eq(log.tenantId, tenantId);
  const [cursor] = filters.cursor
    ? await d.select({ id: log.id, date: log.createdAt }).from(log).where(and(tenant, eq(log.id, filters.cursor)))
    : [];
  const rows = await d.select({
    id: log.id, action: log.action, actorUserId: log.actorUserId, actorName: s.users.name,
    entityType: log.entityType, entityId: log.entityId, createdAt: log.createdAt,
    profileBefore: sql`case when ${log.action} = 'tenant.profile.update' then ${log.before} end`.mapWith(log.before),
    profileAfter: sql`case when ${log.action} = 'tenant.profile.update' then ${log.after} end`.mapWith(log.after),
  }).from(log).leftJoin(s.users, eq(s.users.id, log.actorUserId)).where(and(
    tenant,
    filters.actor ? eq(log.actorUserId, filters.actor) : undefined,
    filters.action === 'impersonation'
      ? inArray(log.action, ['impersonation.start', 'impersonation.elevate', 'impersonation.end'])
      : filters.action ? eq(log.action, filters.action) : undefined,
    filters.entityId ? eq(log.entityId, filters.entityId) : undefined,
    filters.from ? gte(log.createdAt, filters.from) : undefined,
    filters.through ? lt(log.createdAt, filters.through) : undefined,
    cursor ? or(lt(log.createdAt, cursor.date), and(eq(log.createdAt, cursor.date), lt(log.id, cursor.id))) : undefined,
  )).orderBy(desc(log.createdAt), desc(log.id)).limit(AUDIT_PAGE_SIZE + 1);
  return rows.map((row) => ({
    ...row,
    profileBefore: profileValues(row.profileBefore),
    profileAfter: profileValues(row.profileAfter),
  }));
}

export type TenantAuditEvent = Awaited<ReturnType<typeof listTenantAudit>>[number];

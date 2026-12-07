import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { integrityAlerts, memberships, platformSettings, sessions, tenants, users } from '../schema';
import { withWrite, type Db } from '../write';
import { insertAuditRow } from './audit';
import type { TenantDbDeps } from './tenant-db';

export async function isPlatformAdminSession(db: Db, sessionId: string, userId: string): Promise<boolean> {
  const [session] = await db.select({ id: sessions.id }).from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sessionId), eq(users.id, userId), eq(users.isSuperAdmin, true),
      eq(users.isActive, true), eq(users.mustChangePassword, false), gt(sessions.expiresAt, new Date()),
      isNull(sessions.impersonationSessionId)))
    .limit(1);
  return Boolean(session);
}

const auditActor = (userId: string) => ({
  actorUserId: userId, effectiveUserId: userId, impersonationSessionId: null,
  before: null, after: null, ipAddress: null, userAgent: null,
});

const tenantSummary = {
  id: tenants.id, slug: tenants.slug, name: tenants.name, nameBn: tenants.nameBn, status: tenants.status,
};

export async function readPlatformTenants(deps: TenantDbDeps, actorId: string) {
  return withWrite(deps.client, async (tx) => {
    const rows = await tx.select(tenantSummary).from(tenants).orderBy(tenants.slug);
    await insertAuditRow(tx, {
      ...auditActor(actorId), tenantId: null, action: 'admin.tenants.read',
      entityType: 'tenants', entityId: null, after: { count: rows.length },
    });
    return rows;
  });
}

export interface PlatformTenantAdminSummary {
  tenantId: string;
  userId: string;
  name: string;
  mobile: string | null;
}

/** Active non-super-admin `inst_admin` targets per tenant for Super Admin audited recovery (CR05). */
export async function readPlatformTenantAdmins(deps: TenantDbDeps): Promise<PlatformTenantAdminSummary[]> {
  return deps.db
    .select({
      tenantId: memberships.tenantId,
      userId: users.id,
      name: users.name,
      mobile: users.mobile,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.role, 'inst_admin'),
        eq(memberships.status, 'active'),
        eq(users.isActive, true),
        eq(users.isSuperAdmin, false),
      ),
    )
    .orderBy(users.name);
}

export async function readPlatformHealth(deps: TenantDbDeps, actorId: string) {
  return withWrite(deps.client, async (tx) => {
    // shortcut: the health view shows the latest 50 open alerts, paginate when historical triage is needed.
    const rows = await tx.select({
      id: integrityAlerts.id, tenantId: integrityAlerts.tenantId,
      tenantName: tenants.name, tenantNameBn: tenants.nameBn,
      check: integrityAlerts.check, details: integrityAlerts.details, createdAt: integrityAlerts.createdAt,
    }).from(integrityAlerts).leftJoin(tenants, eq(tenants.id, integrityAlerts.tenantId))
      .where(isNull(integrityAlerts.resolvedAt)).orderBy(desc(integrityAlerts.createdAt), desc(integrityAlerts.id)).limit(50);
    for (const row of rows) {
      await insertAuditRow(tx, {
        ...auditActor(actorId), tenantId: row.tenantId, action: 'admin.health.read',
        entityType: 'integrity_alert', entityId: row.id,
      });
    }
    return rows;
  });
}

type Status = typeof tenants.$inferSelect.status;

export async function changePlatformTenantStatus(
  deps: TenantDbDeps,
  actorId: string,
  sessionId: string,
  tenantId: string,
  expected: Status,
  status: Status,
): Promise<boolean | null> {
  return withWrite(deps.client, async (tx) => {
    if (!(await isPlatformAdminSession(tx, sessionId, actorId))) return null;
    const [updated] = await tx.update(tenants).set({ status, updatedAt: new Date() })
      .where(and(eq(tenants.id, tenantId), eq(tenants.status, expected))).returning({ id: tenants.id });
    if (!updated) return false;
    await insertAuditRow(tx, {
      ...auditActor(actorId), tenantId, entityType: 'tenant', entityId: tenantId,
      action: status === 'suspended' ? 'admin.tenant.suspend' : 'admin.tenant.unsuspend',
      before: { status: expected }, after: { status },
    });
    return true;
  });
}

const DEFAULT_PLATFORM_SETTINGS_ID = 'default';

export interface PlatformSettingsDto {
  inviteMessageBn: string | null;
  inviteMessageEn: string | null;
  apkDownloadUrl: string | null;
}

const EMPTY_PLATFORM_SETTINGS: PlatformSettingsDto = {
  inviteMessageBn: null,
  inviteMessageEn: null,
  apkDownloadUrl: null,
};

export async function readPlatformSettings(db: Db): Promise<PlatformSettingsDto> {
  const [row] = await db
    .select({
      inviteMessageBn: platformSettings.inviteMessageBn,
      inviteMessageEn: platformSettings.inviteMessageEn,
      apkDownloadUrl: platformSettings.apkDownloadUrl,
    })
    .from(platformSettings)
    .where(eq(platformSettings.id, DEFAULT_PLATFORM_SETTINGS_ID))
    .limit(1);
  return row ?? EMPTY_PLATFORM_SETTINGS;
}

export async function updatePlatformSettings(
  deps: TenantDbDeps,
  actorId: string,
  sessionId: string,
  next: PlatformSettingsDto,
): Promise<PlatformSettingsDto | null> {
  return withWrite(deps.client, async (tx) => {
    if (!(await isPlatformAdminSession(tx, sessionId, actorId))) return null;
    const [existing] = await tx
      .select({
        inviteMessageBn: platformSettings.inviteMessageBn,
        inviteMessageEn: platformSettings.inviteMessageEn,
        apkDownloadUrl: platformSettings.apkDownloadUrl,
      })
      .from(platformSettings)
      .where(eq(platformSettings.id, DEFAULT_PLATFORM_SETTINGS_ID))
      .limit(1);
    const before = existing ?? EMPTY_PLATFORM_SETTINGS;
    const now = new Date();
    await tx
      .insert(platformSettings)
      .values({
        id: DEFAULT_PLATFORM_SETTINGS_ID,
        ...next,
        updatedBy: actorId,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: platformSettings.id,
        set: {
          ...next,
          updatedBy: actorId,
          updatedAt: now,
        },
      });
    await insertAuditRow(tx, {
      ...auditActor(actorId),
      tenantId: null,
      action: 'admin.platform_settings.update',
      entityType: 'platform_settings',
      entityId: DEFAULT_PLATFORM_SETTINGS_ID,
      before: { ...before },
      after: { ...next },
    });
    return next;
  });
}

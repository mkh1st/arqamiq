import {
  changePlatformTenantStatus,
  readLatestIntegrityRuns,
  readPlatformHealth,
  readPlatformSettings,
  readPlatformTenantAdmins,
  readPlatformTenants,
  updatePlatformSettings,
  type PlatformSettingsDto,
  type PlatformTenantAdminSummary,
} from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
import { AuthzError } from '@/server/auth/rbac';
import { resetInstAdminPasswordBySuperAdmin } from '@/server/auth/staff';
import { requireSuperAdmin } from './auth';
import { evaluateCronHealth } from './integrity';

type TenantStatus = 'active' | 'suspended';

export async function listAdminTenants() {
  const admin = await requireSuperAdmin();
  return readPlatformTenants(getAuth(), admin.id);
}

export async function listAdminTenantAdmins(): Promise<PlatformTenantAdminSummary[]> {
  await requireSuperAdmin();
  return readPlatformTenantAdmins(getAuth());
}

export async function loadAdminHealth() {
  const admin = await requireSuperAdmin();
  return readPlatformHealth(getAuth(), admin.id);
}

export async function loadAdminCronHealth() {
  await requireSuperAdmin();
  const { db } = getAuth();
  const runs = await readLatestIntegrityRuns(db);
  return evaluateCronHealth(runs);
}

export async function setAdminTenantStatus(id: string, expected: TenantStatus, status: TenantStatus) {
  const admin = await requireSuperAdmin();
  const changed = await changePlatformTenantStatus(getAuth(), admin.id, admin.sessionId, id, expected, status);
  if (changed === null) throw new AuthzError('FORBIDDEN');
  return changed;
}

export async function resetAdminTenantAdminPassword(
  input: {
    tenantId: string;
    targetUserId: string;
    reason: string;
    password: string;
    meta?: { ipAddress?: string | null; userAgent?: string | null };
  },
) {
  const admin = await requireSuperAdmin();
  return resetInstAdminPasswordBySuperAdmin(getAuth(), {
    actorUserId: admin.id,
    actorSessionId: admin.sessionId,
    tenantId: input.tenantId,
    targetUserId: input.targetUserId,
    reason: input.reason,
    actorPassword: input.password,
    meta: input.meta,
  });
}

export async function loadAdminPlatformSettings(): Promise<PlatformSettingsDto> {
  await requireSuperAdmin();
  return readPlatformSettings(getAuth().db);
}

export async function saveAdminPlatformSettings(input: PlatformSettingsDto): Promise<PlatformSettingsDto> {
  const admin = await requireSuperAdmin();
  const saved = await updatePlatformSettings(getAuth(), admin.id, admin.sessionId, input);
  if (saved === null) throw new AuthzError('FORBIDDEN');
  return saved;
}

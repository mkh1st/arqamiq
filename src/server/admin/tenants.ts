import { changePlatformTenantStatus, readPlatformHealth, readPlatformTenants } from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
import { AuthzError } from '@/server/auth/rbac';
import { requireSuperAdmin } from './auth';

type TenantStatus = 'active' | 'suspended';

export async function listAdminTenants() {
  const admin = await requireSuperAdmin();
  return readPlatformTenants(getAuth(), admin.id);
}

export async function loadAdminHealth() {
  const admin = await requireSuperAdmin();
  return readPlatformHealth(getAuth(), admin.id);
}

export async function setAdminTenantStatus(id: string, expected: TenantStatus, status: TenantStatus) {
  const admin = await requireSuperAdmin();
  const changed = await changePlatformTenantStatus(getAuth(), admin.id, admin.sessionId, id, expected, status);
  if (changed === null) throw new AuthzError('FORBIDDEN');
  return changed;
}

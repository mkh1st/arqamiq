import { changePlatformTenantStatus, readPlatformHealth, readPlatformTenants } from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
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
  return changePlatformTenantStatus(getAuth(), admin.id, id, expected, status);
}

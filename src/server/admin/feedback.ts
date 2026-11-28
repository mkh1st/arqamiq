import { listPlatformFeedback } from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
import { AuthzError } from '@/server/auth/rbac';
import { requireSuperAdmin } from './auth';

export async function loadAdminFeedback() {
  const admin = await requireSuperAdmin();
  const rows = await listPlatformFeedback(getAuth(), admin.id);
  if (!rows) throw new AuthzError('FORBIDDEN');
  return rows;
}

import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { isPlatformAdminSession } from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
import { AuthzError } from '@/server/auth/rbac';
import { currentAccess } from '@/server/auth/request-scope';
import { currentUser } from '@/server/auth/session';

export async function requireSuperAdmin() {
  if ((await currentAccess())?.access) throw new AuthzError('FORBIDDEN');
  const user = await currentUser();
  if (!user || user.mustChangePassword) throw new AuthzError('FORBIDDEN');
  const { auth, db } = getAuth();
  const session = await auth.api.getSession({ headers: await headers() }).catch(() => null);
  if (!session || !(await isPlatformAdminSession(db, session.session.id, user.id))) {
    throw new AuthzError('FORBIDDEN');
  }
  return { ...user, sessionId: session.session.id };
}

/** Admin pages return the same response for every unauthorized visitor. */
export async function requireSuperAdminPage() {
  try {
    return await requireSuperAdmin();
  } catch (error) {
    if (error instanceof AuthzError) notFound();
    throw error;
  }
}

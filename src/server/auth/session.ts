import { headers } from 'next/headers';
import { getAuth } from './auth';
import { getUser, type PublicUser } from './service';

/**
 * The signed-in user for the current request, or null. Never throws: if the server is misconfigured
 * (missing secret or database) nobody is considered signed in (fail closed).
 */
export async function currentUser(): Promise<PublicUser | null> {
  try {
    const { auth, db } = getAuth();
    return await getUser({ auth, db, headers: await headers() });
  } catch (e) {
    console.error({ action: 'auth.currentUser', error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

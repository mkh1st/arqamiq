import { cookies } from 'next/headers';
import { getAuth } from '@/server/auth/auth';
import {
  DONOR_SESSION_COOKIE,
  getDonorPortalSession,
  type DonorPortalSession,
} from './portal';

/**
 * Resolves the authenticated donor for the current request from `aq.donor_session` ONLY.
 * Never reads staff session cookies (`aq.session_token`). Fails closed (returns null on error).
 */
export async function getCurrentDonorSession(): Promise<DonorPortalSession | null> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(DONOR_SESSION_COOKIE)?.value;
    if (!token) return null;
    const { db } = getAuth();
    return await getDonorPortalSession({ db }, token);
  } catch (e) {
    console.error({
      action: 'donor.portal.session',
      error: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
}

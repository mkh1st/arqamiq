import { cookies } from 'next/headers';
import { accessCookie, endAccess } from '@/server/auth/impersonation-store';
import { toNextJsHandler } from 'better-auth/next-js';
import { getAuth } from '@/server/auth/auth';

// Remaining Better Auth endpoints (get-session, sign-out, ...). Sign-up and sign-in are disabled here on
// purpose: they only happen through the server actions in src/server/auth. Node runtime: libSQL needs it.
export const runtime = 'nodejs';

function handler(method: 'GET' | 'POST') {
  return async (req: Request) => {
    try {
      const d = getAuth();
      const jar = await cookies();
      const id = jar.get(accessCookie)?.value;
      const pathname = new URL(req.url).pathname;
      if (id && (method === 'POST' || pathname.startsWith('/api/auth/callback/'))) {
        const authOrigin = new URL(String(d.auth.options.baseURL)).origin;
        if (method !== 'POST' || pathname !== '/api/auth/sign-out' || req.headers.get('origin') !== authOrigin) {
          return Response.json({ error: 'forbidden' }, { status: 403 });
        }
        try {
          await endAccess(d, req.headers, id, 'logout');
        } catch {
          console.error({ action: 'impersonation.logout', error: 'Audit closure failed' });
        } finally {
          jar.delete(accessCookie);
        }
      }
      return await toNextJsHandler(d.auth)[method](req);
    } catch (e) {
      // Incomplete environment (missing secret/database): fail closed with a generic answer.
      console.error({ action: 'auth.route', error: e instanceof Error ? e.message : String(e) });
      return Response.json({ error: 'unavailable' }, { status: 503 });
    }
  };
}

export const GET = handler('GET');
export const POST = handler('POST');

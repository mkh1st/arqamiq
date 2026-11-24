import { toNextJsHandler } from 'better-auth/next-js';
import { getAuth } from '@/server/auth/auth';

// Remaining Better Auth endpoints (get-session, sign-out, ...). Sign-up and sign-in are disabled here on
// purpose: they only happen through the server actions in src/server/auth. Node runtime: libSQL needs it.
export const runtime = 'nodejs';

function handler(method: 'GET' | 'POST') {
  return async (req: Request) => {
    try {
      return await toNextJsHandler(getAuth().auth)[method](req);
    } catch (e) {
      // Incomplete environment (missing secret/database): fail closed with a generic answer.
      console.error({ action: 'auth.route', error: e instanceof Error ? e.message : String(e) });
      return Response.json({ error: 'unavailable' }, { status: 503 });
    }
  };
}

export const GET = handler('GET');
export const POST = handler('POST');

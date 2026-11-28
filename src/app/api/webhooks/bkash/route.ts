import { getAuth } from '@/server/auth/auth';
import { handleBkashWebhook } from '@/server/payments/bkash';

export const runtime = 'nodejs';

/**
 * POST /api/webhooks/bkash
 * Verifies raw-body HMAC signature and confirms payment server-side via execute + query.
 */
export async function POST(req: Request) {
  let db;
  let client;
  try {
    ({ db, client } = getAuth());
  } catch (err) {
    console.error({
      action: 'webhooks.bkash.db',
      error: err instanceof Error ? err.message : String(err),
    });
    return Response.json({ ok: false, code: 'SERVER_ERROR' }, { status: 503 });
  }

  return handleBkashWebhook(req, { db, client });
}

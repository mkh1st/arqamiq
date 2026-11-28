import { getAuth } from '@/server/auth/auth';
import { handleIntegrityCron } from '@/server/admin/integrity';

export const runtime = 'nodejs';

async function run(req: Request) {
  return handleIntegrityCron(req, () => {
    const { db, client } = getAuth();
    return { db, client };
  });
}

/**
 * GET /api/cron/integrity
 * Triggered nightly by Vercel Cron with `Authorization: Bearer <CRON_SECRET>`.
 */
export async function GET(req: Request) {
  return run(req);
}

/**
 * POST /api/cron/integrity
 * Manual / webhook trigger with `Authorization: Bearer <CRON_SECRET>`.
 */
export async function POST(req: Request) {
  return run(req);
}

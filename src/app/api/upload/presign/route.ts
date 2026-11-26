import { z } from 'zod';
import { resolveCtx } from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
import { currentUser } from '@/server/auth/session';
import { presignRouteBodySchema } from '@/server/uploads/schemas';
import { createUploadPresign } from '@/server/uploads/service';

export const runtime = 'nodejs';

/**
 * POST /api/upload/presign
 * Returns a 5-minute presigned R2 PUT URL scoped to `${tenantId}/...`.
 *  - unauthenticated -> 401
 *  - non-member / unknown slug -> 404 (no tenant-existence oracle)
 *  - suspended / read-only / forbidden -> 403
 *  - invalid mime or > 500 KB -> 400
 *  - R2 env unconfigured -> 503
 */
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) {
    return Response.json({ ok: false, code: 'UNAUTHENTICATED' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, code: 'INVALID_INPUT' }, { status: 400 });
  }

  const parsed = presignRouteBodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { ok: false, code: 'INVALID_INPUT', fieldErrors: z.flattenError(parsed.error).fieldErrors },
      { status: 400 },
    );
  }

  let db;
  try {
    db = getAuth().db;
  } catch (err) {
    console.error({ action: 'upload.presign.db', error: err instanceof Error ? err.message : String(err) });
    return Response.json({ ok: false, code: 'SERVER_ERROR' }, { status: 503 });
  }

  const ctx = await resolveCtx(db, user, parsed.data.slug);
  if (!ctx) {
    return Response.json({ ok: false, code: 'NOT_FOUND' }, { status: 404 });
  }

  const res = await createUploadPresign(ctx, process.env, {
    mime: parsed.data.mime,
    sizeBytes: parsed.data.sizeBytes,
  });
  if (!res.ok) {
    const status =
      res.code === 'TENANT_SUSPENDED' || res.code === 'READ_ONLY' || res.code === 'FORBIDDEN'
        ? 403
        : res.code === 'INVALID_INPUT'
          ? 400
          : 503;
    return Response.json(res, { status });
  }

  return Response.json(res, { status: 200 });
}

import { z } from 'zod';
import { resolveRequestCtx } from '@/server/auth/request-scope';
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

  if (user.mustChangePassword) {
    return Response.json({ ok: false, code: 'FORBIDDEN' }, { status: 403 });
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

  const ctx = await resolveRequestCtx(user, parsed.data.slug, req.headers);
  if (!ctx) {
    return Response.json({ ok: false, code: 'NOT_FOUND' }, { status: 404 });
  }

  const res = await createUploadPresign(ctx, process.env, {
    mime: parsed.data.mime,
    sizeBytes: parsed.data.sizeBytes,
    entryKey: parsed.data.entryKey,
    expenseEntryKey: parsed.data.expenseEntryKey,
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

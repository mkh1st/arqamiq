import { getAuth } from '@/server/auth/auth';
import { getCtx } from '@/server/auth/ctx';
import { getSignedAttachmentUrl } from '@/server/uploads/service';

const inlineTypes = new Set(['image/webp', 'image/jpeg', 'image/png', 'application/pdf']);

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const slug = searchParams.get('slug');
  const attachmentId = searchParams.get('attachmentId');
  if (!slug || !attachmentId) return new Response(null, { status: 404 });

  const ctx = await getCtx(slug);
  const { db, client } = getAuth();
  const signed = await getSignedAttachmentUrl(ctx, { db, client }, process.env, { attachmentId });
  if (!signed.ok) return new Response(null, { status: 404 });

  const upstream = await fetch(signed.data.url, { cache: 'no-store', redirect: 'error' }).catch(() => null);
  const type = upstream?.headers.get('content-type');
  if (!upstream?.ok || !type || !inlineTypes.has(type)) return new Response(null, { status: 404 });

  return new Response(upstream.body, {
    headers: {
      'Content-Type': type,
      'Content-Disposition': 'inline',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

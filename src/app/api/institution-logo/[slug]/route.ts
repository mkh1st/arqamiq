import { readPublishedLogo } from '@/db/repo';
import { getAuth } from '@/server/auth/auth';
import { isValidTenantR2Key } from '@/server/ledger/post';
import { readR2Env, signR2Url } from '@/server/uploads/r2';

const imageTypes = new Set(['image/webp', 'image/png', 'image/jpeg']);

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) return new Response(null, { status: 404 });
  try {
    const logo = await readPublishedLogo(getAuth().db, slug);
    if (!logo?.key || (!isValidTenantR2Key(logo.tenantId, logo.key) && logo.key !== `${logo.tenantId}/branding/logo.webp`)) {
      return new Response(null, { status: 404 });
    }
    const url = signR2Url(readR2Env(process.env), { method: 'GET', key: logo.key, expiresInSec: 60 });
    const upstream = await fetch(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000) });
    const type = upstream.headers.get('content-type');
    if (!upstream.ok || !type || !imageTypes.has(type)) return new Response(null, { status: 404 });
    const extension = type === 'image/jpeg' ? 'jpg' : type.slice(6);
    return new Response(upstream.body, { headers: {
      'Content-Type': type,
      'Content-Disposition': `inline; filename="${slug}.${extension}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    } });
  } catch {
    return new Response(null, { status: 503 });
  }
}

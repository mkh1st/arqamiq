import createMiddleware from 'next-intl/middleware';
import type { NextRequest } from 'next/server';
import { routing } from './i18n/routing';
import { buildCsp, cspHeaderName, newNonce } from './lib/csp';

const intl = createMiddleware(routing);
const dev = process.env.NODE_ENV === 'development';
const reportOnly = process.env.CSP_REPORT_ONLY === '1';
const imgOrigins = (process.env.CSP_IMG_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const r2Account = process.env.R2_ACCOUNT_ID?.trim();
const connectOrigins = [
  ...(r2Account && /^[a-z0-9-]+$/i.test(r2Account) ? [`https://${r2Account}.r2.cloudflarestorage.com`] : []),
  ...(process.env.CSP_CONNECT_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
];

// Next 16 renamed middleware.ts to proxy.ts. Order: locale routing (next-intl), with a fresh CSP nonce per request.
export default function proxy(request: NextRequest) {
  const nonce = newNonce();
  const csp = buildCsp({ nonce, dev, imgOrigins, connectOrigins });
  const header = cspHeaderName(reportOnly);
  // Next reads the nonce from the REQUEST header while rendering and stamps it on its own inline scripts.
  request.headers.set(header, csp);
  request.headers.delete('x-aq-tenant-url');
  if (request.method === 'GET' && /^\/(?:bn|en)\/t\//.test(request.nextUrl.pathname)) {
    request.headers.set('x-aq-tenant-url', request.nextUrl.pathname + request.nextUrl.search);
  }
  const response = intl(request);
  response.headers.set(header, csp);
  return response;
}

export const config = {
  // Everything except API routes, Next internals and files with an extension (icon.svg, fonts, ...).
  matcher: ['/((?!api|trpc|_next|_vercel|.*\\..*).*)'],
};

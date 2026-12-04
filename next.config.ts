import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

// Baseline hardening headers. A Content-Security-Policy needs a nonce strategy for Next's inline
// scripts and is tracked as its own ledger step (P1-S04).
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
];

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // @libsql/client and the PDF/Excel libs need the Node runtime, never Edge (CONTEXT section 2).
  serverExternalPackages: ['@libsql/client', 'libsql'],
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache, must-revalidate' }] },
      { source: '/downloads/ArqamiQ.apk', headers: [
        { key: 'Content-Type', value: 'application/vnd.android.package-archive' },
        { key: 'Content-Disposition', value: 'attachment; filename="ArqamiQ.apk"' },
      ] },
    ];
  },
};
export default withNextIntl(config);

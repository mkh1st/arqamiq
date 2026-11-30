/**
 * Content-Security-Policy builder. Pure and unit-tested; used by src/proxy.ts on every request.
 * Production policy: scripts only from self + this request's nonce ('strict-dynamic' lets Next's
 * trusted loader pull its chunks), no inline/eval, no foreign origins, no framing, no plugins.
 */
const NONCE = /^[A-Za-z0-9+/=_-]+$/;
// A plain https origin only: no wildcard, path, query, whitespace or ';' that could add a directive.
const ORIGIN = /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/i;

export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

export interface CspOptions {
  nonce: string;
  /** `next dev` needs eval (React debugging) and inline styles (HMR). Never true in production. */
  dev: boolean;
  /** Extra image hosts, e.g. the R2 public URL (CSP_IMG_ORIGINS). */
  imgOrigins?: string[];
  /** Extra fetch/XHR origins, e.g. the R2 S3 presigned PUT host. */
  connectOrigins?: string[];
  /** Extra form submission origins, e.g. payment gateway checkout hosts (CSP_FORM_ACTION_ORIGINS). */
  formActionOrigins?: string[];
}

export function buildCsp({
  nonce,
  dev,
  imgOrigins = [],
  connectOrigins = [],
  formActionOrigins = [],
}: CspOptions): string {
  if (!NONCE.test(nonce)) throw new Error('invalid CSP nonce');
  for (const o of imgOrigins) if (!ORIGIN.test(o)) throw new Error(`invalid CSP image origin: ${JSON.stringify(o)} (need a plain https origin)`);
  for (const o of connectOrigins) if (!ORIGIN.test(o)) throw new Error(`invalid CSP connect origin: ${JSON.stringify(o)} (need a plain https origin)`);
  for (const o of formActionOrigins) if (!ORIGIN.test(o)) throw new Error(`invalid CSP form-action origin: ${JSON.stringify(o)} (need a plain https origin)`);

  const d: string[] = [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'${dev ? " 'unsafe-inline'" : ''}`,
    `img-src ${["'self'", 'data:', 'blob:', ...imgOrigins].join(' ')}`,
    `font-src 'self'`,
    `worker-src 'self' blob:`,
    `manifest-src 'self'`,
    `connect-src ${["'self'", ...connectOrigins].join(' ')}`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action ${["'self'", ...formActionOrigins].join(' ')}`,
    `frame-ancestors 'none'`,
  ];
  if (!dev) d.push('upgrade-insecure-requests', 'report-uri /api/csp-report');
  return d.join('; ');
}

/** Enforcing header, or the report-only variant for a safe roll-out (CSP_REPORT_ONLY=1). */
export const cspHeaderName = (reportOnly: boolean) =>
  reportOnly ? 'content-security-policy-report-only' : 'content-security-policy';

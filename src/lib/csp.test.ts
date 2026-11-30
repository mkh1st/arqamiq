import { describe, expect, it } from 'vitest';
import { buildCsp, cspHeaderName, newNonce } from './csp';

const directives = (csp: string) =>
  Object.fromEntries(
    csp
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name, ...values] = d.split(/\s+/);
        return [name, values];
      }),
  ) as Record<string, string[]>;

describe('buildCsp (production)', () => {
  const d = directives(buildCsp({ nonce: 'abc123', dev: false }));

  it('allows scripts only from self and the request nonce, never inline or eval', () => {
    expect(d['script-src']).toEqual(["'self'", "'nonce-abc123'", "'strict-dynamic'"]);
    expect(d['script-src']).not.toContain("'unsafe-inline'");
    expect(d['script-src']).not.toContain("'unsafe-eval'");
  });
  it('locks styles to self and the nonce (no unsafe-inline)', () => {
    expect(d['style-src']).toEqual(["'self'", "'nonce-abc123'"]);
  });
  it('denies everything not explicitly needed', () => {
    expect(d['default-src']).toEqual(["'self'"]);
    expect(d['object-src']).toEqual(["'none'"]);
    expect(d['base-uri']).toEqual(["'self'"]);
    expect(d['form-action']).toEqual(["'self'"]);
    expect(d['frame-ancestors']).toEqual(["'none'"]);
    expect(d['font-src']).toEqual(["'self'"]);
    expect(d['connect-src']).toEqual(["'self'"]);
  });
  it('allows images from self, data: and blob: (receipt previews, compression output)', () => {
    expect(d['img-src']).toEqual(["'self'", 'data:', 'blob:']);
  });
  it('allows workers from self and blob: for browser-image-compression, pdfjs, and service worker', () => {
    expect(d['worker-src']).toEqual(["'self'", 'blob:']);
  });
  it('allows web app manifest only from self', () => {
    expect(d['manifest-src']).toEqual(["'self'"]);
  });
  it('upgrades insecure requests in production only', () => {
    expect('upgrade-insecure-requests' in d).toBe(true);
    expect('upgrade-insecure-requests' in directives(buildCsp({ nonce: 'n', dev: true }))).toBe(false);
  });
  it('reports violations to the same-origin collector in production', () => {
    expect(d['report-uri']).toEqual(['/api/csp-report']);
    expect(directives(buildCsp({ nonce: 'n', dev: true }))['report-uri']).toBeUndefined();
  });
  it('never contains a wildcard source or an http: source', () => {
    const all = Object.values(d).flat();
    expect(all).not.toContain('*');
    expect(all).not.toContain('http:');
  });
});

describe('buildCsp (development)', () => {
  it('adds unsafe-eval for React dev tooling and unsafe-inline styles, nothing else loosened', () => {
    const d = directives(buildCsp({ nonce: 'n', dev: true }));
    expect(d['script-src']).toContain("'unsafe-eval'");
    expect(d['style-src']).toContain("'unsafe-inline'");
    expect(d['script-src']).not.toContain("'unsafe-inline'");
    expect(d['object-src']).toEqual(["'none'"]);
  });
});

describe('extra sources (R2 images etc.)', () => {
  it('appends validated https origins to img-src only', () => {
    const d = directives(buildCsp({ nonce: 'n', dev: false, imgOrigins: ['https://files.example.com'] }));
    expect(d['img-src']).toContain('https://files.example.com');
    expect(d['script-src']).not.toContain('https://files.example.com');
  });
  it('rejects anything that is not a plain https origin (no wildcards, paths, http, semicolons)', () => {
    for (const bad of ['*', 'http://x.com', 'https://x.com/path', 'https://*.x.com', "https://x.com; script-src *", 'x.com', '']) {
      expect(() => buildCsp({ nonce: 'n', dev: false, imgOrigins: [bad] }), bad).toThrow(/origin/i);
    }
  });
  it('appends validated https origins to connect-src only and rejects bad connect origins', () => {
    const d = directives(buildCsp({ nonce: 'n', dev: false, connectOrigins: ['https://acc.r2.cloudflarestorage.com'] }));
    expect(d['connect-src']).toEqual(["'self'", 'https://acc.r2.cloudflarestorage.com']);
    expect(d['script-src']).not.toContain('https://acc.r2.cloudflarestorage.com');
    for (const bad of ['*', 'http://r2.local', 'https://r2.com/bucket', 'https://*.r2.cloudflarestorage.com']) {
      expect(() => buildCsp({ nonce: 'n', dev: false, connectOrigins: [bad] }), bad).toThrow(/origin/i);
    }
  });
  it('appends validated https origins to form-action only and rejects bad form-action origins', () => {
    const d = directives(
      buildCsp({ nonce: 'n', dev: false, formActionOrigins: ['https://tokenized.pay.bka.sh'] }),
    );
    expect(d['form-action']).toEqual(["'self'", 'https://tokenized.pay.bka.sh']);
    expect(d['script-src']).not.toContain('https://tokenized.pay.bka.sh');
    expect(d['connect-src']).not.toContain('https://tokenized.pay.bka.sh');
    for (const bad of [
      '*',
      'http://tokenized.sandbox.bka.sh',
      'https://tokenized.pay.bka.sh/checkout',
      'https://*.bka.sh',
      'https://bka.sh; script-src *',
      '',
    ]) {
      expect(() => buildCsp({ nonce: 'n', dev: false, formActionOrigins: [bad] }), bad).toThrow(/origin/i);
    }
  });
  it('rejects a nonce that could break out of the header', () => {
    for (const bad of ["a'b", 'a b', 'a;b', '', 'a\nb']) {
      expect(() => buildCsp({ nonce: bad, dev: false }), JSON.stringify(bad)).toThrow(/nonce/i);
    }
  });
});

describe('newNonce', () => {
  it('is base64, 16 random bytes, different every call', () => {
    const a = newNonce();
    const b = newNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(a).not.toBe(b);
  });
});

describe('cspHeaderName', () => {
  it('switches between enforcing and report-only', () => {
    expect(cspHeaderName(false)).toBe('content-security-policy');
    expect(cspHeaderName(true)).toBe('content-security-policy-report-only');
  });
});

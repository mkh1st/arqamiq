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
  it('upgrades insecure requests in production only', () => {
    expect('upgrade-insecure-requests' in d).toBe(true);
    expect('upgrade-insecure-requests' in directives(buildCsp({ nonce: 'n', dev: true }))).toBe(false);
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

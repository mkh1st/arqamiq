import { expect, test, type Page } from '@playwright/test';

const nonceOf = (csp: string) => /'nonce-([^']+)'/.exec(csp)?.[1];

/** Collect CSP violations the browser reports, from before any page script runs. */
async function watchViolations(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} blocked ${e.blockedURI || 'inline'}`);
    });
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

test('every page response carries a strict, per-request CSP', async ({ request }) => {
  const a = (await request.get('/bn')).headers()['content-security-policy']!;
  const b = (await request.get('/bn')).headers()['content-security-policy']!;
  expect(a, 'CSP header present').toBeTruthy();
  const script = /script-src ([^;]+)/.exec(a)![1]!;
  expect(script).toContain("'self'");
  expect(script).toContain("'strict-dynamic'");
  expect(script).not.toContain('unsafe-inline');
  expect(script).not.toContain('unsafe-eval');
  for (const must of ["object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'", "form-action 'self'", "default-src 'self'"]) {
    expect(a, must).toContain(must);
  }
  expect(nonceOf(a), 'nonce present').toBeTruthy();
  expect(nonceOf(a), 'a fresh nonce for every request').not.toBe(nonceOf(b));
});

test('CSP also covers redirects and the localized 404', async ({ request }) => {
  const redirect = await request.get('/', { maxRedirects: 0 });
  expect(redirect.status()).toBeGreaterThanOrEqual(300);
  expect(redirect.headers()['content-security-policy']).toBeTruthy();
  const nf = await request.get('/bn/no-such-page');
  expect(nf.status()).toBe(404);
  expect(nf.headers()['content-security-policy']).toBeTruthy();
});

for (const path of ['/bn', '/en', '/bn/no-such-page']) {
  test(`${path}: the page works under the CSP with zero violations`, async ({ page }) => {
    const violations = await watchViolations(page);
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    const res = await page.goto(path);
    const header = res!.headers()['content-security-policy']!;
    const nonce = nonceOf(header)!;
    await page.evaluate(() => document.fonts.ready);

    // Next's own inline scripts carry exactly this response's nonce
    const inline = await page.evaluate(() => [...document.querySelectorAll('script:not([src])')].map((s) => (s as HTMLScriptElement).nonce));
    expect(inline.length, 'there are inline scripts to check').toBeGreaterThan(0);
    for (const n of inline) expect(n, 'inline script nonce').toBe(nonce);

    // JavaScript really ran (hydration): Next's runtime is present
    expect(await page.evaluate(() => 'next' in window), 'Next client runtime started').toBe(true);
    // Self-hosted fonts and CSS were not blocked
    expect(await page.evaluate(() => [...document.fonts].some((f) => f.status === 'loaded'))).toBe(true);
    expect(await violations(), 'no CSP violations').toEqual([]);
    expect(errors.filter((e) => /content security policy|refused to/i.test(e)), 'no CSP console errors').toEqual([]);
  });
}

// Attack simulation: markup an attacker managed to inject into the HTML (XSS). page.evaluate() cannot be used for this:
// code run through DevTools is exempt from script CSP, so it would "prove" nothing.
test('the policy really blocks injected markup: inline script, inline handler, foreign script, eval by a nonced script', async ({ page }) => {
  const violations = await watchViolations(page);
  await page.route('**/bn', async (route) => {
    const res = await route.fetch();
    const nonce = nonceOf(res.headers()['content-security-policy']!)!;
    const injected = [
      '<script>window.__xssInline = 1</script>', // no nonce
      '<img src="data:," onerror="window.__xssHandler = 1">', // inline event handler
      '<script src="https://example.com/x.js"></script>', // foreign origin, parser-inserted
      `<script nonce="${nonce}">try { eval('window.__xssEval = 1') } catch (e) { window.__evalBlocked = true }</script>`, // trusted script, but eval is forbidden
      `<script nonce="${nonce}">window.__trusted = 1</script>`, // control: a nonced inline script DOES run
    ].join('');
    await route.fulfill({ response: res, body: (await res.text()).replace('</body>', injected + '</body>') });
  });
  await page.goto('/bn');
  await page.waitForTimeout(500);
  const r = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return { inline: w.__xssInline, handler: w.__xssHandler, evalRan: w.__xssEval, evalBlocked: w.__evalBlocked, trusted: w.__trusted };
  });
  expect(r.trusted, 'control: a script with the right nonce runs, so the test setup is valid').toBe(1);
  expect(r.inline, 'inline script without nonce did not run').toBeUndefined();
  expect(r.handler, 'inline event handler did not run').toBeUndefined();
  expect(r.evalRan, 'eval did not run').toBeUndefined();
  expect(r.evalBlocked, 'eval was refused even for a nonced script').toBe(true);
  const v = (await violations()).join(' | ');
  expect(v).toMatch(/script-src-elem blocked inline/);
  expect(v).toMatch(/script-src-attr/);
  expect(v).toContain('https://example.com/x.js');
  expect(v).toMatch(/script-src blocked eval/);
});

test('a form cannot post to another origin and the page cannot be framed', async ({ page, request }) => {
  const violations = await watchViolations(page);
  await page.goto('/bn');
  await page.evaluate(() => {
    const form = document.createElement('form');
    form.action = 'https://example.com/steal';
    form.method = 'post';
    document.body.appendChild(form);
    form.requestSubmit?.();
  });
  await page.waitForTimeout(300);
  expect((await violations()).join(' ')).toContain('form-action');
  expect((await request.get('/bn')).headers()['content-security-policy']).toContain("frame-ancestors 'none'");
});

test('CSP report collector accepts browser-format reports', async ({ page }) => {
  const response = await page.goto('/bn');
  expect(response?.headers()['content-security-policy']).toContain('report-uri /api/csp-report');

  const status = await page.evaluate(async () => {
    const response = await fetch('/api/csp-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/csp-report' },
      body: JSON.stringify({ 'csp-report': { 'effective-directive': 'img-src', disposition: 'enforce' } }),
    });
    return response.status;
  });
  expect(status).toBe(204);
});

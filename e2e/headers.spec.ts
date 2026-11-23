import { expect, test } from '@playwright/test';

test('responses carry baseline security headers and do not advertise the framework', async ({ request }) => {
  for (const path of ['/', '/no-such-page']) {
    const h = (await request.get(path)).headers();
    expect(h['x-powered-by'], `${path}: no X-Powered-By`).toBeUndefined();
    expect(h['x-content-type-options'], path).toBe('nosniff');
    expect(h['x-frame-options'], path).toBe('DENY');
    expect(h['referrer-policy'], path).toBe('strict-origin-when-cross-origin');
    expect(h['permissions-policy'], path).toContain('geolocation=()');
    expect(h['strict-transport-security'], path).toContain('max-age=');
  }
});

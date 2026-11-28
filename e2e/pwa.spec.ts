import { expect, test, type Page } from '@playwright/test';

async function watchViolations(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} blocked ${e.blockedURI || 'inline'}`);
    });
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow, 'no horizontal scroll').toBe(false);
}

test('manifest, icons, and service worker bypass locale redirects and return 200', async ({ request }) => {
  const manifestRes = await request.get('/manifest.webmanifest', { maxRedirects: 0 });
  expect(manifestRes.status()).toBe(200);
  const manifestJson = (await manifestRes.json()) as {
    name: string;
    short_name: string;
    start_url: string;
    display: string;
    theme_color: string;
    icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
  };
  expect(manifestJson.name).toContain('ArqamiQ');
  expect(manifestJson.start_url).toBe('/bn');
  expect(manifestJson.display).toBe('standalone');
  expect(manifestJson.theme_color).toBe('#134e35');
  expect(manifestJson.icons.some((i) => i.src === '/icons/maskable-192.png' && i.purpose === 'maskable')).toBe(true);

  for (const iconPath of [
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    '/icons/maskable-192.png',
    '/icons/maskable-512.png',
    '/icons/apple-touch-icon.png',
  ]) {
    const iconRes = await request.get(iconPath, { maxRedirects: 0 });
    expect(iconRes.status(), iconPath).toBe(200);
    expect(iconRes.headers()['content-type'], iconPath).toContain('image/png');
  }

  const swRes = await request.get('/sw.js', { maxRedirects: 0 });
  expect(swRes.status()).toBe(200);
  expect(swRes.headers()['content-type']).toContain('javascript');
});

for (const path of ['/bn/offline', '/offline.html']) {
  test(`${path}: renders Bangla offline state cleanly with zero CSP violations or horizontal overflow`, async ({ page }) => {
    const violations = await watchViolations(page);
    const errors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });

    const res = await page.goto(path);
    expect(res?.status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'ইন্টারনেট সংযোগ নেই' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    expect(await violations(), 'no CSP violations').toEqual([]);
    expect(errors, 'no console errors').toEqual([]);
  });
}

test('/en/offline renders localized English offline page', async ({ page }) => {
  const violations = await watchViolations(page);
  const res = await page.goto('/en/offline');
  expect(res?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'No internet connection' })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  expect(await violations()).toEqual([]);
});

test('service worker registers, never caches authenticated/API routes, and serves offline fallback when offline', async ({
  page,
  context,
}) => {
  const violations = await watchViolations(page);
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });

  await page.goto('/bn');
  const swScope = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return reg.scope;
  });
  expect(swScope).toContain('/');

  // Trigger navigations and API fetches; sensitive HTML/API routes must NEVER enter CacheStorage.
  await page.goto('/bn/me');
  await page.goto('/bn/t/demo-madrasa');
  await page.evaluate(async () => {
    await fetch('/api/auth/get-session').catch(() => {});
  });

  const cachedUrls = await page.evaluate(async () => {
    const keys = await caches.keys();
    const urls: string[] = [];
    for (const k of keys) {
      const cache = await caches.open(k);
      const reqs = await cache.keys();
      for (const r of reqs) urls.push(new URL(r.url).pathname);
    }
    return urls;
  });

  expect(cachedUrls).toContain('/offline.html');
  for (const sensitive of ['/bn', '/bn/me', '/bn/login', '/bn/t/demo-madrasa', '/api/auth/get-session']) {
    expect(cachedUrls, `${sensitive} must not be cached`).not.toContain(sensitive);
  }
  expect(errors, 'no online console errors').toEqual([]);

  // Simulate offline navigation and verify static Bangla fallback renders with zero CSP violations.
  try {
    await context.setOffline(true);
    await page.goto('/bn/me');
    await expect(page.getByRole('heading', { name: 'ইন্টারনেট সংযোগ নেই' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
  } finally {
    await context.setOffline(false);
  }

  expect(await violations(), 'no CSP violations online or offline').toEqual([]);
});

test('install prompt banner appears only after the 3rd visit and can be dismissed', async ({ page }) => {
  const violations = await watchViolations(page);

  // Visit 1: count becomes 1 -> banner must stay hidden even if beforeinstallprompt fires.
  await page.goto('/bn');
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('aq_visit_count')))
    .toBe('1');
  await page.evaluate(() => {
    const ev = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: string; platform: string }>;
    };
    ev.prompt = async () => {};
    ev.userChoice = Promise.resolve({ outcome: 'dismissed', platform: 'web' });
    window.dispatchEvent(ev);
  });
  await expect(page.getByTestId('pwa-install-banner')).toHaveCount(0);

  // Simulate 2 prior visits so this new session increments aq_visit_count to 3.
  await page.evaluate(() => {
    window.localStorage.setItem('aq_visit_count', '2');
    window.localStorage.removeItem('aq_install_dismissed');
    window.sessionStorage.removeItem('aq_visit_counted');
  });
  await page.reload();

  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('aq_visit_count')))
    .toBe('3');

  await page.evaluate(() => {
    const ev = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: string; platform: string }>;
    };
    ev.prompt = async () => {};
    ev.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });
    window.dispatchEvent(ev);
  });

  const banner = page.getByTestId('pwa-install-banner');
  await expect(banner).toBeVisible();
  await assertNoHorizontalOverflow(page);

  // Touch target >= 44px on both Install and Dismiss controls.
  for (const id of ['pwa-install-button', 'pwa-install-dismiss']) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box?.height ?? 0, `${id} height >= 44px`).toBeGreaterThanOrEqual(44);
  }

  await page.getByTestId('pwa-install-dismiss').click();
  await expect(banner).toHaveCount(0);
  expect(await page.evaluate(() => window.localStorage.getItem('aq_install_dismissed'))).toBe('1');
  expect(await violations()).toEqual([]);
});

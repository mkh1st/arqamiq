import { randomInt } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { createClient } from '@libsql/client';
import { expect, test, type Page, type Response } from '@playwright/test';

const DB_URL = 'file:./e2e-auth.db';
const REASON = 'ভুল অঙ্ক লেখা হয়েছে';

async function rows(sql: string, tenantId: string) {
  const db = createClient({ url: DB_URL });
  try {
    await db.execute('PRAGMA busy_timeout = 15000');
    return (await db.execute({ sql, args: [tenantId] })).rows;
  } finally {
    db.close();
  }
}

async function measureRoute(page: Page, path: string) {
  await page.addInitScript(() => {
    const metric = window as Window & { launchLcpMs?: number };
    metric.launchLcpMs = 0;
    new PerformanceObserver((list) => {
      metric.launchLcpMs = list.getEntries().at(-1)?.startTime ?? metric.launchLcpMs;
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  });
  const cdp = await page.context().newCDPSession(page);
  const scripts = new Map<string, Response>();
  const collectScript = (response: Response) => {
    if (response.request().resourceType() === 'script') scripts.set(response.url(), response);
  };
  page.on('response', collectScript);
  try {
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.setBypassServiceWorker', { bypass: true });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 70,
      downloadThroughput: 4_000_000 / 8,
      uploadThroughput: 1_000_000 / 8,
      connectionType: 'cellular4g',
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.goto(path, { waitUntil: 'networkidle' });
    const timing = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
      return {
        lcpMs: (window as Window & { launchLcpMs?: number }).launchLcpMs ?? 0,
        ttfbMs: navigation.responseStart,
      };
    });
    const bundles = await Promise.all([...scripts.values()].map(async (response) => ({
      path: new URL(response.url()).pathname,
      gzipBytes: gzipSync(await response.body()).byteLength,
    })));
    const gzipBytes = bundles.reduce((total, script) => total + script.gzipBytes, 0);
    return { ...timing, gzipBytes, bundles };
  } finally {
    page.off('response', collectScript);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await cdp.detach();
  }
}

test('360px launch journey persists signup, posting, receipt, reversal, and reporting', async ({ page, browser, baseURL }, info) => {
  const tag = randomInt(10_000_000, 100_000_000);
  const slug = `launch-journey-${tag}`;
  const mobile = `019${tag}`;
  const tenantUrl = `/bn/t/${slug}`;
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.18.${randomInt(256)}.${randomInt(1, 255)}` });
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('লঞ্চ অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(mobile);
  await page.locator('input[name=password]').fill('correct horse battery');
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);
  await page.locator('input[name=name]').fill(`Launch Journey ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${tenantUrl}$`));

  const [membership] = await rows(
    `SELECT t.id, m.role, m.status FROM tenants t JOIN memberships m ON m.tenant_id = t.id WHERE t.slug = ?`,
    slug,
  );
  expect(membership).toMatchObject({ role: 'inst_admin', status: 'active' });
  const tenantId = String(membership!.id);

  await page.goto(`${tenantUrl}/entry`);
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('quick-amount-500').click();
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  const [entry] = await rows(
    `SELECT j.id, j.type, j.status, j.amount, r.receipt_no, r.share_token, r.voided_by_entry_id
       FROM journal_entries j JOIN receipts r ON r.entry_id = j.id AND r.tenant_id = j.tenant_id
      WHERE j.tenant_id = ?`,
    tenantId,
  );
  expect(entry).toMatchObject({ type: 'income', status: 'posted', amount: 50_000, voided_by_entry_id: null });
  await page.getByTestId('entry-view-receipt-link').click();
  await expect(page.getByTestId('receipt-no')).toHaveText(String(entry!.receipt_no));

  const publicPage = await browser.newPage({ baseURL, viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  const receiptUrl = `/bn/receipt/${entry!.share_token}`;
  try {
    await publicPage.goto(receiptUrl);
    await expect(publicPage.getByTestId('receipt-no')).toHaveText(String(entry!.receipt_no));
    await expect(publicPage.getByTestId('receipt-void-watermark')).toHaveCount(0);

    await page.goto(`${tenantUrl}/transactions`);
    await page.getByTestId(`tx-reverse-btn-${entry!.id}`).click();
    await page.getByTestId('reverse-reason-input').fill(REASON);
    await page.getByTestId('reverse-confirm-btn').click();
    await expect(page.getByTestId('tx-reverse-success')).toBeVisible();
    await publicPage.reload();
    await expect(publicPage.getByTestId('receipt-void-watermark')).toBeVisible();
  } finally {
    await publicPage.close();
  }

  const [reversal] = await rows(
    `SELECT j.status, j.amount, j.reversal_reason, j.reverses_entry_id, r.entry_id, a.action
       FROM journal_entries j
       JOIN receipts r ON r.voided_by_entry_id = j.id AND r.tenant_id = j.tenant_id
       JOIN audit_logs a ON a.entity_id = j.id AND a.tenant_id = j.tenant_id AND a.action = 'entry.reverse'
      WHERE j.tenant_id = ? AND j.type = 'reversal'`,
    tenantId,
  );
  expect(reversal).toMatchObject({
    status: 'posted',
    amount: 50_000,
    reversal_reason: REASON,
    reverses_entry_id: entry!.id,
    entry_id: entry!.id,
    action: 'entry.reverse',
  });
  const balances = await rows('SELECT balance FROM ledger_accounts WHERE tenant_id = ? AND balance <> 0', tenantId);
  expect(balances).toHaveLength(0);

  await page.goto(`${tenantUrl}/reports`);
  await expect(page.getByTestId('fund-total-net')).toContainText('৳০.০০');
  await page.getByTestId('report-tab-cashbook').click();
  await expect(page.getByTestId('cashbook-hidden-note')).toBeVisible();
  await expect(page.getByTestId(`cashbook-row-${entry!.id}`)).toHaveCount(0);
  await page.getByTestId('hide-reversed-toggle').uncheck();
  await expect(page.getByTestId(`cashbook-row-${entry!.id}`)).toBeVisible();

  const metrics = [];
  for (const path of [tenantUrl, `${tenantUrl}/entry`]) {
    const coldPage = await page.context().newPage();
    const timing = await measureRoute(coldPage, path).finally(() => coldPage.close());
    const route = path.endsWith('/entry') ? 'entry' : 'dashboard';
    metrics.push({ route, ...timing });
    expect.soft(timing.gzipBytes, `${route} initial JavaScript gzip bytes`).toBeGreaterThan(0);
    expect.soft(timing.gzipBytes, `${route} initial JavaScript gzip bytes`).toBeLessThan(150_000);
    expect.soft(timing.lcpMs, `${route} LCP (ms)`).toBeGreaterThan(0);
    expect.soft(timing.lcpMs, `${route} LCP (ms)`).toBeLessThan(2_500);
  }
  const report = JSON.stringify(metrics, null, 2);
  await info.attach('launch-performance', { body: report, contentType: 'application/json' });
  console.log(JSON.stringify(metrics.map(({ route, gzipBytes, lcpMs, ttfbMs }) => ({ route, gzipBytes, lcpMs, ttfbMs })), null, 2));
});

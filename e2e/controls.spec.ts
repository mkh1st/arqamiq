import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';

const PW = 'correct horse battery';
const rnd = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
const mobile = () => `01${3 + Math.floor(Math.random() * 7)}${rnd(8)}`;

const run = async <T>(fn: (c: ReturnType<typeof createClient>) => Promise<T>) => {
  const c = createClient({ url: 'file:./e2e-auth.db' });
  try {
    await c.execute('PRAGMA busy_timeout = 15000');
    return await fn(c);
  } finally {
    c.close();
  }
};
const rows = (sql: string, args: unknown[] = []) =>
  run(async (c) => (await c.execute({ sql, args: args as never })).rows as unknown as Record<string, unknown>[]);

test.beforeEach(async ({ page }) => {
  const ip = `192.0.2.${1 + Math.floor(Math.random() * 250)}`;
  await page.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip + '' } }));
});

async function watchViolations(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

async function setupAdmin(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('কন্ট্রোল অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Controls Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`নিয়ন্ত্রণ প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/controls-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  return { slug, tenantId: String(ten!.id) };
}

test('admin sets opening balance, toggles overdraft (red negative badge), locks/unlocks month (PERIOD_LOCKED), and updates backdateDays', async ({ page }) => {
  const violations = await watchViolations(page);
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  const info = await setupAdmin(page);
  const vw = page.viewportSize()!.width;

  await page.goto(`/bn/t/${info.slug}/settings`);
  await page.getByTestId('settings-nav-controls').click();
  await expect(page).toHaveURL(new RegExp(`/bn/t/${info.slug}/settings/controls$`));
  await expect(page.getByTestId('controls-settings-title')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  for (const tid of ['settings-nav-controls', 'lock-period-btn', 'backdate-save-btn']) {
    const box = (await page.getByTestId(tid).boundingBox())!;
    expect(box.height, `${tid} height >= 44`).toBeGreaterThanOrEqual(44);
  }

  // 1. Opening balance on GF (৳500) -> button disables after posting
  await page.getByTestId('opening-bal-btn-GF').click();
  await page.getByTestId('ob-amount-input').fill('500');
  await page.getByTestId('ob-submit-btn').click();
  await expect(page.getByTestId('opening-bal-btn-GF')).toBeDisabled();

  // 2. Enable overdraft on GF with reason -> post ৳800 expense (< ৳1,000 voucher threshold) -> red negative badge (-৳300)
  await page.getByTestId('toggle-od-btn-GF').click();
  await page.getByTestId('od-reason-input').fill('সাময়িক বেতন পরিশোধ');
  await page.getByTestId('od-confirm-btn').click();
  await expect(page.getByTestId('fund-od-badge-GF')).toHaveText('ওভারড্রাফট চালু');

  await page.goto(`/bn/t/${info.slug}/entry`);
  await page.getByTestId('entry-type-expense').click();
  await page.getByTestId('head-chip-SALARY').click();
  await page.getByTestId('entry-amount-input').fill('800');
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();

  await page.goto(`/bn/t/${info.slug}`);
  await expect(page.getByTestId('fund-negative-badge-GF')).toBeVisible();

  await page.getByTestId('manage-overdraft-GF').click();
  await expect(page).toHaveURL(/settings\/controls#fund-GF$/);
  await expect(page.getByTestId('control-negative-badge-GF')).toBeVisible();

  // 3. Lock current month -> posting fails with PERIOD_LOCKED -> unlock with reason -> posting succeeds
  const currentMonth = (await page.getByTestId('lock-period-input').inputValue()).trim();
  await page.getByTestId('lock-period-btn').click();
  await expect(page.getByTestId(`locked-period-${currentMonth}`)).toBeVisible();

  await page.goto(`/bn/t/${info.slug}/entry`);
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('quick-amount-500').click();
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('bottom-sheet').getByTestId('error-state')).toContainText('বন্ধ (লক)');

  await page.goto(`/bn/t/${info.slug}/settings/controls`);
  await page.getByTestId(`unlock-period-${currentMonth}`).click();
  await page.getByTestId('unlock-reason-input').fill('বাদ পড়া রসিদ এন্ট্রির জন্য');
  await page.getByTestId('unlock-confirm-btn').click();
  await expect(page.getByTestId(`locked-period-${currentMonth}`)).toHaveCount(0);

  // 4. Update backdateDays with reason and verify persisted on reload
  await page.getByTestId('backdate-days-input').fill('21');
  await page.getByTestId('backdate-reason-input').fill('সাপ্তাহিক হিসাব তোলার জন্য');
  await page.getByTestId('backdate-save-btn').click();
  await expect(page.getByTestId('controls-status-banner')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('backdate-days-input')).toHaveValue('21');

  expect(consoleErrors, 'no console errors').toEqual([]);
  expect(await violations(), 'no CSP violations').toEqual([]);
});

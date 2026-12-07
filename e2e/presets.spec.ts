import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';

/**
 * P2-S05 in a real browser: institution type presets at signup (shop vs madrasah)
 * across 360px, 375px, and 1280px viewports.
 */
const PW = 'correct horse battery';
const rnd = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
const mobile = () => `01${3 + Math.floor(Math.random() * 7)}${rnd(8)}`;

const rows = async (sql: string, args: unknown[] = []) => {
  const c = createClient({ url: 'file:./e2e-auth.db' });
  try {
    await c.execute('PRAGMA busy_timeout = 15000');
    return (await c.execute({ sql, args: args as never })).rows as unknown as Record<string, unknown>[];
  } finally {
    c.close();
  }
};

test.beforeEach(async ({ page }) => {
  const ip = `198.51.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  await page.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }));
});

async function signUpUser(page: Page, locale: 'bn' | 'en', submitName: string) {
  await page.goto(`/${locale}/signup`);
  await page.locator('input[name=name]').fill('Preset Founder');
  await page.locator('input[name=identifier]').fill(mobile());
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: submitName, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/institution/new$`));
}

async function noOverflow(page: Page) {
  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);
}

test('shop preset: seeds single Business Fund and hides donors/transfers from sidebar & mobile More sheet', async ({ page }) => {
  const violations: string[] = [];
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });

  await signUpUser(page, 'en', 'Create account');
  await expect(page.getByTestId('institution-type-select')).toHaveValue('madrasah');
  await page.getByTestId('institution-type-select').selectOption('shop');
  await expect(page.getByText('Creates a single Business Fund')).toBeVisible();
  await noOverflow(page);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Rahim Traders ${tag}`);
  await page.locator('input[name=address]').fill('Chawk Bazar, Dhaka');
  await page.getByRole('button', { name: 'Create institution', exact: true }).click();

  await expect(page).toHaveURL(new RegExp(`/en/t/rahim-traders-${tag}$`));
  await expect(page.getByTestId('fund-list').locator('li')).toHaveText(['Business Fund৳0.00']);
  await expect(page.getByTestId('fund-list')).not.toContainText('Miskin');
  await expect(page.getByTestId('fund-list')).not.toContainText('Fatiha');
  await noOverflow(page);

  const vw = page.viewportSize()!.width;
  if (vw >= 1024) {
    await expect(page.getByTestId('desktop-sidebar')).toBeVisible();
    await expect(page.getByTestId('side-uploads')).toHaveCount(0);
    await expect(page.getByTestId('side-settings')).toBeVisible();
    await expect(page.getByTestId('side-donors')).toHaveCount(0);
    await expect(page.getByTestId('side-transfers')).toHaveCount(0);
  } else {
    await expect(page.getByTestId('bottom-nav')).toBeVisible();
    await page.getByTestId('nav-more').click();
    await expect(page.getByTestId('more-uploads')).toHaveCount(0);
    await expect(page.getByTestId('more-settings')).toBeVisible();
    await expect(page.getByTestId('more-donors')).toHaveCount(0);
    await expect(page.getByTestId('more-transfers')).toHaveCount(0);
  }

  // Persisted DB state
  const [t] = await rows('SELECT id, type, settings FROM tenants WHERE name = ?', [`Rahim Traders ${tag}`]);
  expect(t!.type).toBe('shop');
  expect(JSON.parse(String(t!.settings)).modules).toEqual({
    donors: false,
    pledges: false,
    goods: false,
    loans: true,
    transfers: false,
    online_pay: true,
  });
  const funds = await rows('SELECT code FROM funds WHERE tenant_id = ?', [t!.id]);
  expect(funds.map((f) => f.code)).toEqual(['BIZ']);

  // Routes remain safe if navigated directly
  await page.goto(`/en/t/rahim-traders-${tag}/donors`);
  await expect(page.getByTestId('donors-page-title')).toBeVisible();

  violations.push(...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)));
  expect(violations, 'no CSP violations').toEqual([]);
});

test('madrasah preset (Bangla): defaults to madrasah, seeds 3 funds, and shows donors & transfers nav links', async ({ page }) => {
  await signUpUser(page, 'bn', 'অ্যাকাউন্ট খুলুন');
  await expect(page.getByTestId('institution-type-select')).toHaveValue('madrasah');
  await noOverflow(page);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Darul Huda ${tag}`);
  await page.locator('input[name=nameBn]').fill(`দারুল হুদা ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();

  await expect(page).toHaveURL(new RegExp(`/bn/t/darul-huda-${tag}$`));
  await expect(page.getByTestId('fund-list').locator('li')).toHaveText([
    'সাধারণ তহবিল৳০.০০',
    'মিসকিন তহবিল৳০.০০',
    'ফাতিহা তহবিল৳০.০০',
  ]);
  await noOverflow(page);

  const vw = page.viewportSize()!.width;
  if (vw >= 1024) {
    await expect(page.getByTestId('side-donors')).toBeVisible();
    await expect(page.getByTestId('side-transfers')).toBeVisible();
    await expect(page.getByTestId('side-uploads')).toHaveCount(0);
    await expect(page.getByTestId('side-settings')).toBeVisible();
  } else {
    await page.getByTestId('nav-more').click();
    await expect(page.getByTestId('more-donors')).toBeVisible();
    await expect(page.getByTestId('more-transfers')).toBeVisible();
    await expect(page.getByTestId('more-uploads')).toHaveCount(0);
    await expect(page.getByTestId('more-settings')).toBeVisible();
  }
});

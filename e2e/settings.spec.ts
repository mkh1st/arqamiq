import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';

const PW = 'correct horse battery';
const rnd = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
const mobile = () => `01${3 + Math.floor(Math.random() * 7)}${rnd(8)}`;
const e164 = (m: string) => `+880${m.slice(1)}`;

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

async function setupAdminInstitution(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('সেটিংস অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Settings Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`সেটিংস প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/settings-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  return { slug, tenantId: String(ten!.id), adminMobile: m };
}

test('admin manages funds (D13 restricted lock), heads/sub-types (entry hiding + history), payment methods, and cashier gets 404', async ({ page }) => {
  const violations = await watchViolations(page);
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  const info = await setupAdminInstitution(page);
  const vw = page.viewportSize()!.width;
  const isDesktop = vw >= 1024;

  // Navigate via sidebar (>=1024) or More bottom sheet (<1024)
  if (isDesktop) {
    await page.getByTestId('side-settings').click();
  } else {
    await page.getByTestId('nav-more').click();
    await page.getByTestId('more-settings').click();
  }
  await expect(page).toHaveURL(new RegExp(`/bn/t/${info.slug}/settings$`));
  await expect(page.getByTestId('settings-page-title')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  // Touch target >= 44px on tabs and Add fund button
  for (const tid of ['settings-tab-funds', 'settings-tab-heads', 'settings-tab-paymentMethods', 'add-fund-btn']) {
    const box = (await page.getByTestId(tid).boundingBox())!;
    expect(box.height, `${tid} height >= 44`).toBeGreaterThanOrEqual(44);
  }

  // 1. Create a restricted fund ZAKAT -> edit while empty (uncheck then re-check)
  await page.getByTestId('add-fund-btn').click();
  await page.locator('input[name=code]').fill('ZAKAT');
  await page.locator('input[name=name]').fill('Zakat Fund');
  await page.locator('input[name=nameBn]').fill('যাকাত তহবিল');
  await page.getByTestId('fund-restricted-toggle').check();
  await page.getByTestId('fund-save-btn').click();
  await expect(page.getByTestId('fund-card-ZAKAT')).toBeVisible();

  await page.getByTestId('edit-fund-ZAKAT').click();
  const toggleEmpty = page.getByTestId('fund-restricted-toggle');
  await expect(toggleEmpty).toBeEnabled();
  await toggleEmpty.uncheck();
  await page.getByTestId('fund-save-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);

  await page.getByTestId('edit-fund-ZAKAT').click();
  await page.getByTestId('fund-restricted-toggle').check();
  await page.getByTestId('fund-save-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);

  // 2. Heads & sub-types: create TUITION head + MONTHLY sub-type
  await page.getByTestId('settings-tab-heads').click();
  await page.getByTestId('add-head-btn').click();
  await page.locator('input[name=code]').fill('TUITION');
  await page.locator('input[name=name]').fill('Tuition Fee');
  await page.locator('input[name=nameBn]').fill('টিউশন ফি');
  await page.getByTestId('head-save-btn').click();
  await expect(page.getByTestId('head-card-TUITION')).toBeVisible();

  await page.getByTestId('add-subtype-TUITION').click();
  await page.locator('input[name=code]').fill('MONTHLY');
  await page.locator('input[name=name]').fill('Monthly');
  await page.locator('input[name=nameBn]').fill('মাসিক');
  await page.getByTestId('subtype-save-btn').click();
  await expect(page.getByTestId('subtype-row-TUITION-MONTHLY')).toBeVisible();

  // 3. Payment methods: create bKash method -> edit -> deactivate
  await page.getByTestId('settings-tab-paymentMethods').click();
  await page.getByTestId('add-pm-btn').click();
  await page.locator('select[name=type]').selectOption('bkash');
  const paymentLabel = page.locator('#pm-label');
  await paymentLabel.click();
  await paymentLabel.pressSequentially('bKash Personal');
  await expect(paymentLabel).toHaveValue('bKash Personal');
  await expect(paymentLabel).toBeFocused();
  await page.locator('#pm-account').fill('01811000999');
  await page.locator('input[name=donorTransferEnabled]').check();
  await page.getByTestId('pm-save-btn').click();
  await expect(page.getByTestId('pm-list')).toContainText('bKash Personal');

  await page.getByTestId('add-pm-btn').click();
  await page.locator('select[name=type]').selectOption('bkash');
  await paymentLabel.fill('bKash Merchant');
  await page.getByRole('dialog').locator('summary').click();
  await page.locator('input[name=accountNumber]').fill('01711000999');
  await page.locator('input[name=appKey]').fill('e2e-sandbox-key');
  await page.locator('input[name=appSecret]').fill('e2e-sandbox-secret');
  await page.locator('input[name=username]').fill('e2e-sandbox-user');
  await page.locator('input[name=password]').fill('e2e-sandbox-password');
  await expect(page.locator('input[name=merchantSandbox]')).toBeChecked();
  await page.getByTestId('pm-save-btn').click();
  await expect(page.getByTestId('pm-list')).toContainText('bKash Merchant');
  const bkashCard = page.getByTestId('pm-list').locator('li').filter({ hasText: 'bKash Merchant' });
  await bkashCard.getByTestId(/^edit-pm-/).click();
  await expect(page.getByTestId('bottom-sheet')).toContainText('মার্চেন্ট তথ্য সংরক্ষিত আছে');
  await expect(page.locator('input[name=appSecret]')).toHaveValue('');
  await expect(page.locator('input[name=password]')).toHaveValue('');
  await page.getByTestId('bottom-sheet-close').click();

  // 4. Post an entry into ZAKAT using TUITION + MONTHLY
  await page.goto(`/bn/t/${info.slug}/entry`);
  await page.getByTestId('fund-pill-ZAKAT').click();
  await page.getByTestId('head-chip-TUITION').click();
  await page.getByTestId('subtype-chip-MONTHLY').click();
  await page.getByTestId('quick-amount-500').click();
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();

  // 5. Return to settings: ZAKAT restricted toggle must now be disabled with Shariah explanation (D13)
  await page.goto(`/bn/t/${info.slug}/settings`);
  await page.getByTestId('edit-fund-ZAKAT').click();
  await expect(page.getByTestId('fund-restricted-toggle')).toBeDisabled();
  await expect(page.getByTestId('fund-restricted-locked-reason')).toBeVisible();
  await page.getByTestId('bottom-sheet-close').click();

  // 6. Deactivate TUITION head -> hidden from entry form while transaction history stays intact
  await page.getByTestId('settings-tab-heads').click();
  await page.getByTestId('toggle-head-TUITION').click();
  await expect(page.getByTestId('head-status-TUITION')).toHaveText('নিষ্ক্রিয়');

  await page.goto(`/bn/t/${info.slug}/entry`);
  await expect(page.getByTestId('head-chip-TUITION')).toHaveCount(0);

  await page.goto(`/bn/t/${info.slug}/transactions`);
  const rowLocator = isDesktop ? page.getByTestId('tx-table-row') : page.getByTestId('tx-row');
  await expect(rowLocator.first()).toContainText('টিউশন ফি');

  // 7. Cashier cannot access settings (sees 404 page and no settings nav link)
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-signout').click();
  await expect(page).toHaveURL(/\/bn\/login$/);

  const cashM = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('Cashier Settings');
  await page.locator('input[name=identifier]').fill(cashM);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const [cashU] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(cashM)]);
  await run(async (c) => {
    await c.execute({
      sql: 'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      args: [`m-set-cash-${rnd(6)}`, info.tenantId, String(cashU!.id), 'cashier', 'active', Date.now(), Date.now()] as never,
    });
  });

  await page.goto(`/bn/t/${info.slug}`);
  if (isDesktop) {
    await expect(page.getByTestId('side-settings')).toHaveCount(0);
  } else {
    await page.getByTestId('nav-more').click();
    await expect(page.getByTestId('more-settings')).toHaveCount(0);
    await page.keyboard.press('Escape');
  }

  await page.goto(`/bn/t/${info.slug}/settings`);
  await expect(page.getByRole('heading', { name: 'পৃষ্ঠাটি খুঁজে পাওয়া যায়নি' })).toBeVisible();
  await expect(page.getByTestId('settings-page-title')).toHaveCount(0);

  expect(consoleErrors, 'no console errors').toEqual([]);
  expect(await violations(), 'no CSP violations').toEqual([]);
});

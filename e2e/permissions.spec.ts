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

async function routeWithRandomIp(page: Page) {
  const ip = `192.0.2.${1 + Math.floor(Math.random() * 250)}`;
  await page.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip + '' } }));
}

test('admin grants receipt_book.manage to cashier -> cashier creates book -> reset revokes it (360/375/1280px)', async ({ page, browser }) => {
  await routeWithRandomIp(page);
  const vw = page.viewportSize()!.width;

  const adminMobile = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('অনুমতি অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(adminMobile);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Perm Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`অনুমতি প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/perm-org/);
  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');

  const cashierCtx = await browser.newContext({ viewport: page.viewportSize()! });
  const cashierPage = await cashierCtx.newPage();
  await routeWithRandomIp(cashierPage);
  try {
    const cashierMobile = mobile();
    await cashierPage.goto('/bn/signup');
    await cashierPage.locator('input[name=name]').fill('ক্যাশিয়ার রসিদ');
    await cashierPage.locator('input[name=identifier]').fill(cashierMobile);
    await cashierPage.locator('input[name=password]').fill(PW);
    await cashierPage.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
    await expect(cashierPage).toHaveURL(/\/bn\/institution\/new$/);

    const ts = Date.now();
    await run(async (c) => {
      const [ten] = (await c.execute({ sql: 'SELECT id FROM tenants WHERE slug = ?', args: [slug] })).rows;
      const [usr] = (await c.execute({ sql: 'SELECT id FROM users WHERE mobile = ?', args: [e164(cashierMobile)] })).rows;
      await c.execute({
        sql: 'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
        args: [`m-cash-${rnd(6)}`, ten!.id, usr!.id, 'cashier', 'active', ts, ts] as never,
      });
    });

    // Before grant: cashier cannot create receipt books and gets localized 404 on /settings/permissions
    await cashierPage.goto(`/bn/t/${slug}/settings/permissions`);
    await expect(cashierPage.getByRole('heading', { name: 'পৃষ্ঠাটি খুঁজে পাওয়া যায়নি' })).toBeVisible();
    await expect(cashierPage.getByTestId('permissions-settings-title')).toHaveCount(0);
    await cashierPage.goto(`/en/t/${slug}/receipt-books`);
    await expect(cashierPage.getByTestId('receipt-book-create')).toHaveCount(0);

    // Admin navigates from /settings -> Permissions tab
    await page.goto(`/bn/t/${slug}/settings`);
    await page.getByTestId('settings-nav-permissions').click();
    await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/settings/permissions$`));
    await expect(page.getByTestId('permissions-settings-title')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'permissions no horizontal scroll').toBeLessThanOrEqual(vw);

    // Critical capabilities show locked badge and stay disabled
    for (const lockedCap of ['user.manage', 'transfer.manage', 'period.manage', 'goods.writeoff', 'receipt.rotate_link']) {
      await expect(page.getByTestId(`perm-locked-${lockedCap}`)).toBeVisible();
      await expect(page.getByTestId(`perm-switch-${lockedCap}-cashier`)).toBeDisabled();
    }

    // Grant receipt_book.manage to cashier
    const cashierBookSwitch = page.getByTestId('perm-switch-receipt_book.manage-cashier');
    await expect(cashierBookSwitch).toHaveAttribute('aria-checked', 'false');
    await cashierBookSwitch.click();
    await expect(cashierBookSwitch).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('permissions-banner')).toBeVisible();

    // Verify receipt_book.view_all also flipped on automatically via implication
    await expect(page.getByTestId('perm-switch-receipt_book.view_all-cashier')).toHaveAttribute('aria-checked', 'true');

    // Cashier reloads /en/t/[slug]/receipt-books -> can create a book!
    await cashierPage.reload();
    await expect(cashierPage.getByTestId('receipt-book-create')).toBeVisible();
    await cashierPage.getByTestId('receipt-book-create').click();
    const dialog = cashierPage.getByRole('dialog');
    await dialog.getByLabel('Book number').fill('CB-01');
    await dialog.getByLabel('Page from').fill('201');
    await dialog.getByLabel('Page to').fill('250');
    await dialog.getByTestId('receipt-book-create-submit').click();
    await expect(dialog).toHaveCount(0);
    await expect(cashierPage.getByTestId('receipt-book-row').filter({ hasText: 'CB-01' })).toBeVisible();

    // Cashier can open /reports without crashing (readPublishedLogo does not require inst_admin)
    await cashierPage.goto(`/bn/t/${slug}/reports`);
    await expect(cashierPage.getByTestId('reports-page-title')).toBeVisible();
    expect(await cashierPage.evaluate(() => document.documentElement.scrollWidth), 'reports no horizontal scroll').toBeLessThanOrEqual(vw);

    // Grant fund.manage to cashier -> cashier sees ONLY Funds & heads + Modules tabs on /settings
    const cashierFundSwitch = page.getByTestId('perm-switch-fund.manage-cashier');
    await expect(cashierFundSwitch).toHaveAttribute('aria-checked', 'false');
    await cashierFundSwitch.click();
    await expect(cashierFundSwitch).toHaveAttribute('aria-checked', 'true');

    await cashierPage.goto(`/bn/t/${slug}/settings`);
    await expect(cashierPage.getByTestId('settings-page-title')).toBeVisible();
    await expect(cashierPage.getByTestId('settings-nav-master')).toBeVisible();
    await expect(cashierPage.getByTestId('settings-nav-modules')).toBeVisible();
    for (const hiddenTab of ['settings-nav-users', 'settings-nav-permissions', 'settings-nav-controls', 'settings-nav-profile', 'settings-nav-audit']) {
      await expect(cashierPage.getByTestId(hiddenTab)).toHaveCount(0);
    }

    // Admin resets permissions to defaults -> cashier loses create button and /settings access
    await page.getByTestId('permissions-reset-btn').click();
    await expect(cashierBookSwitch).toHaveAttribute('aria-checked', 'false');
    await expect(cashierFundSwitch).toHaveAttribute('aria-checked', 'false');
    await cashierPage.goto(`/en/t/${slug}/receipt-books`);
    await expect(cashierPage.getByTestId('receipt-book-create')).toHaveCount(0);
    await cashierPage.goto(`/bn/t/${slug}/settings`);
    await expect(cashierPage.getByRole('heading', { name: 'পৃষ্ঠাটি খুঁজে পাওয়া যায়নি' })).toBeVisible();

    // Audit rows recorded in SQLite
    const auditCount = await run(async (c) => {
      const r = await c.execute({
        sql: "SELECT COUNT(*) n FROM audit_logs WHERE action = 'role_permission.update' AND tenant_id = (SELECT id FROM tenants WHERE slug = ?)",
        args: [slug],
      });
      return Number(r.rows[0]?.n ?? 0);
    });
    expect(auditCount).toBeGreaterThanOrEqual(2);
  } finally {
    await cashierCtx.close();
  }
});

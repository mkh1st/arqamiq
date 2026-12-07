import { randomUUID } from 'node:crypto';
import { createClient, type InArgs } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';

async function execute(sql: string, args: InArgs) {
  const client = createClient({ url: 'file:./e2e-auth.db' });
  try {
    await client.execute('PRAGMA busy_timeout = 15000');
    return (await client.execute({ sql, args })).rows;
  } finally {
    client.close();
  }
}

async function signUp(page: Page, email: string) {
  const ip = `198.51.100.${1 + Math.floor(Math.random() * 250)}`;
  await page.route('**/*', (route) => route.continue({
    headers: { ...route.request().headers(), 'x-forwarded-for': ip },
  }));
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('Console Test');
  await page.locator('input[name=identifier]').fill(email);
  await page.locator('input[name=password]').fill('correct horse battery');
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);
}

test('platform admin can read audited alerts and suspend posting while tenant reads remain available', async ({ page: staff, browser, baseURL }) => {
  const tag = randomUUID().slice(0, 8);
  await signUp(staff, `tenant-${tag}@example.com`);
  await staff.locator('input[name=name]').fill(`Console Org ${tag}`);
  await staff.locator('input[name=mobile]').fill('01712345678');
  await staff.locator('input[name=address]').fill('Dhaka');
  await staff.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(staff).toHaveURL(/\/bn\/t\/console-org/);
  const slug = new URL(staff.url()).pathname.split('/').at(-1)!;
  const [tenant] = await execute('SELECT id FROM tenants WHERE slug = ?', [slug]);

  const denied = await staff.goto('/en/admin');
  expect(denied?.status()).toBe(404);
  await expect(staff.getByText(`Console Org ${tag}`)).toHaveCount(0);
  const healthDenied = await staff.goto('/en/admin/health');
  expect(healthDenied?.status()).toBe(404);
  const settingsDenied = await staff.goto('/en/admin/settings');
  expect(settingsDenied?.status()).toBe(404);

  const viewport = staff.viewportSize()!;
  const mobile = viewport.width < 768;
  const platformContext = await browser.newContext({ baseURL, viewport, isMobile: mobile, hasTouch: mobile });
  try {
    const platform = await platformContext.newPage();
    const email = `platform-${tag}@example.com`;
    await signUp(platform, email);
    await execute('UPDATE users SET is_super_admin = 1 WHERE email = ?', [email]);
    const [admin] = await execute('SELECT id FROM users WHERE email = ?', [email]);
    const alertId = randomUUID();
    await execute('INSERT INTO integrity_alerts (id, tenant_id, "check", details, created_at) VALUES (?, ?, ?, ?, ?)',
      [alertId, String(tenant!.id), 'balance_drift', JSON.stringify({ difference: tag }), Date.now()]);

    await staff.goto(`/bn/t/${slug}/entry`);
    await staff.getByTestId('head-chip-DONATION').click();
    await staff.getByTestId('subtype-chip-ZAKAT').click();
    await staff.getByTestId('quick-amount-500').click();
    await staff.getByTestId('entry-review-btn').click();
    await expect(staff.getByTestId('entry-confirm-btn')).toBeVisible();

    await platform.goto('/en/login');
    await expect(platform).toHaveURL(/\/en\/admin$/);
    const card = platform.getByTestId(`platform-tenant-${slug}`);
    await expect(card.getByRole('heading')).toHaveText(`Console Org ${tag}`);
    expect(await platform.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(staff.viewportSize()!.width);
    await card.getByRole('button', { name: 'Suspend institution' }).click();
    await expect(card.getByText('Suspended', { exact: true })).toBeVisible();
    await staff.getByTestId('entry-confirm-btn').click();
    await expect(staff.getByText('এই প্রতিষ্ঠানটি সাময়িকভাবে স্থগিত আছে। নতুন হিসাব লেখা যাবে না।')).toBeVisible();
    await expect(staff.getByTestId('entry-receipt-card')).toHaveCount(0);
    const entries = await execute('SELECT id FROM journal_entries WHERE tenant_id = ?', [String(tenant!.id)]);
    expect(entries).toHaveLength(0);

    await staff.goto(`/bn/t/${slug}`);
    await expect(staff.getByTestId('tenant-suspended')).toBeVisible();
    await staff.goto(`/bn/t/${slug}/entry`);
    await expect(staff.getByTestId('entry-review-btn')).toBeDisabled();

    await platform.getByRole('link', { name: 'Ledger health' }).click();
    await expect(platform.getByTestId('cron-health-card')).toBeVisible();
    await expect(platform.getByTestId('cron-health-card')).toHaveAttribute('data-status', 'missed');
    expect(await platform.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(staff.viewportSize()!.width);
    const alert = platform.getByRole('listitem').filter({ hasText: `Console Org ${tag}` });
    await expect(alert.getByRole('heading')).toHaveText('Balance discrepancy');
    await alert.getByText('Technical details').click();
    await expect(alert.locator('pre')).toContainText(tag);
    await expect.poll(async () => (await execute(
      "SELECT entity_id FROM audit_logs WHERE actor_user_id = ? AND tenant_id = ? AND action = 'admin.health.read' AND entity_id = ?",
      [String(admin!.id), String(tenant!.id), alertId],
    )).length).toBeGreaterThan(0);

    await platform.getByRole('link', { name: 'Institutions' }).click();
    await card.getByRole('button', { name: 'Restore institution' }).click();
    await expect(card.getByText('Active', { exact: true })).toBeVisible();

    await platform.getByRole('link', { name: 'Platform settings' }).click();
    await expect(platform).toHaveURL(/\/en\/admin\/settings$/);
    expect(await platform.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(staff.viewportSize()!.width);
    const driveUrl = 'https://drive.google.com/file/d/example123/view';
    await platform.getByTestId('platform-settings-apk-url').fill(driveUrl);
    await platform.getByTestId('platform-settings-invite-bn').fill(`স্বাগতম {name} - {login} - {credential} - {apk}`);
    await platform.getByTestId('platform-settings-invite-en').fill(`Welcome {name} - {login} - {credential} - {apk}`);
    await platform.getByTestId('platform-settings-submit').click();
    await expect(platform.getByTestId('platform-settings-status')).toHaveText('Platform settings saved.');
    await platform.reload();
    await expect(platform.getByTestId('platform-settings-apk-url')).toHaveValue(driveUrl);
    await expect(platform.getByTestId('platform-settings-invite-bn')).toHaveValue(`স্বাগতম {name} - {login} - {credential} - {apk}`);
    await expect(platform.getByTestId('platform-settings-invite-en')).toHaveValue(`Welcome {name} - {login} - {credential} - {apk}`);
    await platform.getByRole('link', { name: 'Institutions' }).click();
    await expect.poll(async () => (await execute(
      "SELECT action FROM audit_logs WHERE actor_user_id = ? AND tenant_id = ? AND action IN ('admin.tenant.suspend', 'admin.tenant.unsuspend')",
      [String(admin!.id), String(tenant!.id)],
    )).map((r) => r.action).sort()).toEqual(['admin.tenant.suspend', 'admin.tenant.unsuspend']);

    // CR05: Super Admin audited sole inst_admin password recovery
    await platform.getByTestId(`platform-recovery-toggle-${String(tenant!.id)}`).click();
    await platform.locator(`#recovery-reason-${String(tenant!.id)}`).fill(`Verified owner call ${tag}`);
    await platform.locator(`#recovery-password-${String(tenant!.id)}`).fill('correct horse battery');
    await platform.getByTestId(`platform-recovery-submit-${String(tenant!.id)}`).click();
    const tempPwEl = platform.getByTestId(`platform-recovery-temp-${String(tenant!.id)}`);
    await expect(tempPwEl).toBeVisible();
    const tempPassword = (await tempPwEl.textContent())!.trim();
    expect(tempPassword).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    // Existing staff session was revoked; logging in with tempPassword lands on /change-password
    await staff.goto(`/bn/t/${slug}`);
    await expect(staff).toHaveURL(/\/bn\/login/);
    await staff.waitForLoadState('networkidle');
    await staff.locator('input[name=identifier]').fill(`tenant-${tag}@example.com`);
    await staff.locator('input[name=password]').fill(tempPassword);
    await expect(staff.locator('input[name=identifier]')).toHaveValue(`tenant-${tag}@example.com`);
    await expect(staff.locator('input[name=password]')).toHaveValue(tempPassword);
    await staff.getByRole('button', { name: 'লগইন', exact: true }).click();
    await expect(staff).toHaveURL(/\/bn\/change-password$/);
  } finally {
    await platformContext.close();
  }
});

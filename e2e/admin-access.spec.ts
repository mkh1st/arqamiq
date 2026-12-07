import { randomUUID } from 'node:crypto';
import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';

const password = 'correct horse battery';

async function rows(sql: string, args: (number | string)[]) {
  const client = createClient({ url: 'file:./e2e-auth.db' });
  try {
    await client.execute('PRAGMA busy_timeout = 15000');
    return (await client.execute({ sql, args })).rows;
  } finally {
    client.close();
  }
}

async function signUp(page: Page, email: string, name: string) {
  const ip = `198.18.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}`;
  await page.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }));
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill(name);
  await page.locator('input[name=identifier]').fill(email);
  await page.locator('input[name=password]').fill(password);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/institution\/new$/);
}

test('tenant-scoped admin access requires password elevation, records both identities and ends on exit', async ({ page, browser, baseURL }) => {
  const tag = randomUUID().slice(0, 8);
  await signUp(page, `target-${tag}@example.com`, 'Support target');
  await page.locator('input[name=name]').fill(`Access Org ${tag}`);
  await page.locator('input[name=mobile]').fill('01712345678');
  await page.locator('input[name=address]').fill('Dhaka');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/access-org/);
  const slug = new URL(page.url()).pathname.split('/').at(-1)!;
  const [tenant] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const tenantId = String(tenant?.id);

  const viewport = page.viewportSize()!;
  const mobile = viewport.width < 768;
  const context = await browser.newContext({ baseURL, viewport, isMobile: mobile, hasTouch: mobile });
  try {
    const admin = await context.newPage();
    const adminEmail = `access-${tag}@example.com`;
    await signUp(admin, adminEmail, 'Platform operator');
    await rows('UPDATE users SET is_super_admin = 1 WHERE email = ?', [adminEmail]);
    await admin.goto('/en/admin/access');
    await admin.getByRole('combobox', { name: 'Institution and staff member' }).fill(`Access Org ${tag}`);
    await admin.getByRole('option', { name: `Access Org ${tag} · Support target` }).click();
    await admin.getByLabel('Reason').fill('Investigate a support request');
    await admin.getByRole('button', { name: 'Start read-only access' }).click();
    await expect(admin).toHaveURL(new RegExp(`/en/t/${slug}$`));
    await admin.goto(`/en/t/${slug}/entry`);
    await expect(admin.getByText('Viewing as Support target · Read-only')).toBeVisible();
    await expect(admin.getByTestId('entry-review-btn')).toBeDisabled();

    const [active] = await rows('SELECT id, actor_user_id, target_user_id, mode FROM impersonation_sessions WHERE tenant_id = ?', [tenantId]);
    expect(active?.mode).toBe('read');
    expect(active?.actor_user_id).not.toEqual(active?.target_user_id);
    expect((await page.goto('/en/admin/access'))?.status()).toBe(404);
    expect((await admin.goto('/en/admin'))?.status()).toBe(404);
    await admin.goto(`/en/t/${slug}/entry`);
    await admin.getByText('Request write access', { exact: true }).click();
    const elevate = async (secret: string) => {
      await admin.getByLabel('Reason').fill('Post the institution correction');
      await admin.getByLabel('Your Super Admin password').fill(secret);
      await admin.getByRole('button', { name: 'Enable writes' }).click();
    };
    await elevate('wrong password');
    await expect(admin.getByText('The request was denied. Check the details and try again.', { exact: true })).toBeVisible();
    await elevate(password);
    await expect(admin.getByText('Viewing as Support target · Write access')).toBeVisible();
    await admin.getByTestId('head-chip-DONATION').click();
    await admin.getByTestId('subtype-chip-ZAKAT').click();
    await admin.getByTestId('quick-amount-500').click();
    await admin.getByTestId('entry-review-btn').click();
    await admin.getByTestId('entry-confirm-btn').click();
    await expect(admin.getByTestId('entry-receipt-card')).toBeVisible();
    const [entry] = await rows('SELECT created_by, actor_user_id, impersonation_session_id FROM journal_entries WHERE tenant_id = ?', [tenantId]);
    expect(entry).toMatchObject({
      created_by: active!.target_user_id, actor_user_id: active!.actor_user_id, impersonation_session_id: active!.id,
    });

    await admin.getByRole('button', { name: 'Exit admin access' }).click();
    await expect(admin).toHaveURL(/\/en\/admin$/);
    const events = await rows("SELECT action FROM audit_logs WHERE tenant_id = ? AND action LIKE 'impersonation.%' ORDER BY created_at", [tenantId]);
    expect(events.map((event) => event.action)).toEqual(['impersonation.start', 'impersonation.elevate', 'impersonation.end']);
    await page.goto(`/en/t/${slug}/settings/audit?action=impersonation`);
    await expect(page.getByRole('link', { name: 'Admin access log' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'impersonation.end', exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

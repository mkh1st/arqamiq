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
  const ip = `198.51.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  await page.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }));
});

async function assertResponsiveTouchAndClean(page: Page, consoleErrors: string[]) {
  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `no horizontal scroll at ${vw}px`).toBeLessThanOrEqual(vw);
  for (const el of await page.locator('main input:not([type=hidden]), main select, main button, main a').all()) {
    if (!(await el.isVisible())) continue;
    const box = await el.boundingBox();
    if (!box) continue;
    expect(box.height, 'touch target height >= 44px').toBeGreaterThanOrEqual(44);
  }
  const csp = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
  expect(csp, 'zero CSP violations').toEqual([]);
  expect(consoleErrors, 'zero console errors').toEqual([]);
}

for (const viewport of [
  { width: 360, height: 800 },
  { width: 375, height: 812 },
  { width: 1280, height: 800 },
]) {
  test(`P5-S04 profile, old-slug redirect, audit filters & cashier 404 at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    await page.addInitScript(() => {
      (window as unknown as { __csp: string[] }).__csp = [];
      document.addEventListener('securitypolicyviolation', (e) =>
        (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`),
      );
    });

    await page.goto('/en/signup');
    await page.locator('input[name=name]').fill('Profile Admin');
    await page.locator('input[name=identifier]').fill(mobile());
    await page.locator('input[name=password]').fill(PW);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/en\/institution\/new$/);

    const tag = rnd(8);
    const oldSlug = `prof-old-${tag}`;
    const newSlug = `prof-new-${tag}`;
    await page.locator('input[name=name]').fill(`Madrasa ${tag}`);
    await page.locator('input[name=address]').fill('Old Address');
    await page.locator('input[name=slug]').fill(oldSlug);
    await page.getByRole('button', { name: 'Create institution', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/en/t/${oldSlug}$`));

    const [tenant] = await rows('SELECT id, created_by FROM tenants WHERE slug = ?', [oldSlug]);
    const tenantId = String(tenant!.id);
    const ownerId = String(tenant!.created_by);

    await page.goto(`/en/t/${oldSlug}/settings`);
    await page.getByTestId('settings-nav-profile').click();
    await expect(page).toHaveURL(new RegExp(`/en/t/${oldSlug}/settings/profile$`));
    await assertResponsiveTouchAndClean(page, consoleErrors);

    await page.locator('input[name=address]').fill('New Address');
    await page.locator('input[name=slug]').fill(newSlug);
    await page.getByRole('button', { name: 'Save profile' }).click();
    await expect(page).toHaveURL(new RegExp(`/en/t/${newSlug}/settings/profile\\?saved=1$`));
    await expect(page.getByText('Profile saved.')).toBeVisible();

    // Old slug redirects for active member
    await page.goto(`/en/t/${oldSlug}/settings/profile`);
    await expect(page).toHaveURL(new RegExp(`/en/t/${newSlug}/settings/profile$`));
    await expect(page.locator('input[name=address]')).toHaveValue('New Address');

    // Audit log filters + no secret leak
    const secret = `secret-audit-${tag}`;
    await rows(
      'INSERT INTO audit_logs (id, tenant_id, actor_user_id, action, after, created_at) VALUES (?,?,?,?,?,?)',
      [`aud-e2e-${tag}`, tenantId, ownerId, 'test.secret.event', JSON.stringify({ password: secret, memo: secret }), Date.now()],
    );
    await page.getByTestId('settings-nav-audit').click();
    await expect(page).toHaveURL(new RegExp(`/en/t/${newSlug}/settings/audit$`));
    await assertResponsiveTouchAndClean(page, consoleErrors);
    expect(await page.content()).not.toContain(secret);

    await page.getByTestId('audit-actor-picker').fill('Profile Admin');
    await page.getByRole('option', { name: /Profile Admin/ }).click();
    await page.locator('select[name=action]').selectOption('tenant.profile.update');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page.getByRole('heading', { name: 'Institution profile updated' })).toBeVisible();
    await expect(page.getByText('Previous value · Old Address')).toBeVisible();
    await expect(page.getByText('New value · New Address')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'test.secret.event' })).toHaveCount(0);

    // Cashier gets 404 on both profile and audit
    await rows('UPDATE memberships SET role = ? WHERE tenant_id = ? AND user_id = ?', ['cashier', tenantId, ownerId]);
    for (const p of ['profile', 'audit']) {
      await page.goto(`/en/t/${newSlug}/settings/${p}`);
      await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    }
  });
}

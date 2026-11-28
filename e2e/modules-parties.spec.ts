import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';

/**
 * P5-S05 in a real browser: module toggles (nav links hide/restore cleanly),
 * parties CRUD + soft-deactivate/reactivate + audit rows, across 360px, 375px, and 1280px.
 */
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
  test(`P5-S05 module toggles hide/restore nav and parties CRUD + audit at ${viewport.width}px`, async ({ page }) => {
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
    await page.locator('input[name=name]').fill('Module Admin');
    await page.locator('input[name=identifier]').fill(mobile());
    await page.locator('input[name=password]').fill(PW);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/en\/institution\/new$/);

    const tag = rnd(6);
    await page.locator('input[name=name]').fill(`Mod Org ${tag}`);
    await page.locator('input[name=address]').fill('Dhaka');
    await page.getByRole('button', { name: 'Create institution', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/en/t/mod-org-${tag}$`));

    const slug = `mod-org-${tag}`;
    const [tenant] = await rows('SELECT id, created_by FROM tenants WHERE slug = ?', [slug]);
    const tenantId = String(tenant!.id);
    const ownerId = String(tenant!.created_by);

    // Navigate to Settings -> Modules & Parties
    await page.goto(`/en/t/${slug}/settings`);
    await page.getByTestId('settings-nav-modules').click();
    await expect(page).toHaveURL(new RegExp(`/en/t/${slug}/settings/modules$`));
    await expect(page.getByTestId('modules-settings-title')).toBeVisible();
    await assertResponsiveTouchAndClean(page, consoleErrors);

    // 1. Toggle donors & transfers OFF, save, and verify nav links disappear
    await page.getByTestId('module-toggle-donors').click();
    await page.getByTestId('module-toggle-transfers').click();
    await page.getByTestId('save-modules-btn').click();
    await expect(page.getByTestId('modules-status-banner')).toContainText('Module settings saved.');

    if (viewport.width >= 1024) {
      await expect(page.getByTestId('side-donors')).toHaveCount(0);
      await expect(page.getByTestId('side-transfers')).toHaveCount(0);
      await expect(page.getByTestId('side-goods')).toBeVisible();
    } else {
      await page.getByTestId('nav-more').click();
      await expect(page.getByTestId('more-donors')).toHaveCount(0);
      await expect(page.getByTestId('more-transfers')).toHaveCount(0);
      await expect(page.getByTestId('more-goods')).toBeVisible();
      await page.getByTestId('bottom-sheet-close').click();
    }

    // 2. Toggle donors & transfers back ON, save, and verify nav links restore
    await page.getByTestId('module-toggle-donors').click();
    await page.getByTestId('module-toggle-transfers').click();
    await page.getByTestId('save-modules-btn').click();
    await expect(page.getByTestId('module-toggle-donors')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('modules-status-banner')).toContainText('Module settings saved.');

    if (viewport.width >= 1024) {
      await expect(page.getByTestId('side-donors')).toBeVisible();
      await expect(page.getByTestId('side-transfers')).toBeVisible();
    } else {
      await page.getByTestId('nav-more').click();
      await expect(page.getByTestId('more-donors')).toBeVisible();
      await expect(page.getByTestId('more-transfers')).toBeVisible();
      await page.getByTestId('bottom-sheet-close').click();
    }

    // 3. Create party with Bangla digits mobile, edit, deactivate, reactivate
    await page.getByTestId('add-party-btn').click();
    await page.getByTestId('party-type-select').selectOption('person');
    await page.getByTestId('party-name-input').fill('Haji Karim');
    await page.getByTestId('party-name-bn-input').fill('হাজী করিম');
    await page.getByTestId('party-mobile-input').fill('০১৭১২-৩৪৫৬৭৮');
    await page.getByTestId('party-address-input').fill('Motijheel, Dhaka');
    await page.getByTestId('party-submit-btn').click();

    await expect(page.getByTestId('parties-list')).toContainText('Haji Karim');
    await expect(page.getByTestId('parties-list')).toContainText('+8801712345678');

    const [party] = await rows('SELECT id FROM parties WHERE tenant_id = ? AND name = ?', [tenantId, 'Haji Karim']);
    const partyId = String(party!.id);

    await page.getByTestId(`edit-party-${partyId}`).click();
    await page.getByTestId('party-type-select').selectOption('bank');
    await page.getByTestId('party-name-input').fill('Islami Bank BD');
    await page.getByTestId('party-submit-btn').click();
    await expect(page.getByTestId(`party-row-${partyId}`)).toContainText('Islami Bank BD');
    await expect(page.getByTestId(`party-type-${partyId}`)).toHaveText('Bank');

    await page.getByTestId(`toggle-party-${partyId}`).click();
    await expect(page.getByTestId(`party-status-${partyId}`)).toHaveText('Inactive');

    await page.getByTestId(`toggle-party-${partyId}`).click();
    await expect(page.getByTestId(`party-status-${partyId}`)).toHaveText('Active');

    await assertResponsiveTouchAndClean(page, consoleErrors);

    // Verify audit rows persisted in DB
    const auditActions = await rows('SELECT action FROM audit_logs WHERE tenant_id = ?', [tenantId]);
    const actionsSet = new Set(auditActions.map((r) => String(r.action)));
    expect(actionsSet.has('settings.modules.update')).toBe(true);
    expect(actionsSet.has('party.create')).toBe(true);
    expect(actionsSet.has('party.update')).toBe(true);
    expect(actionsSet.has('party.deactivate')).toBe(true);
    expect(actionsSet.has('party.activate')).toBe(true);

    // Cashier gets 404 on /settings/modules
    await rows('UPDATE memberships SET role = ? WHERE tenant_id = ? AND user_id = ?', ['cashier', tenantId, ownerId]);
    await page.goto(`/en/t/${slug}/settings/modules`);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  });
}

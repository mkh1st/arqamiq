import { createClient } from '@libsql/client';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

/**
 * P2-S04 in a real browser: a person signs up, creates an institution from /me, and lands on its workspace
 * with the three default funds. Real session cookie, real production build, throw-away database.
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
  await page.locator('input[name=name]').fill('Test Founder');
  await page.locator('input[name=identifier]').fill(mobile());
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: submitName, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${locale}/institution/new$`));
}

async function noOverflow(page: Page) {
  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);
  for (const el of await page.locator('main input:not([type=hidden]), main button, main a').all()) {
    const box = (await el.boundingBox())!;
    expect(box.x, 'left gutter >= 16px').toBeGreaterThanOrEqual(16);
    expect(vw - (box.x + box.width), 'right gutter >= 16px').toBeGreaterThanOrEqual(16);
  }
}

test('English journey: sign up -> create institution -> workspace with 3 default funds, admin role', async ({ page }) => {
  const violations: string[] = [];
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await signUpUser(page, 'en', 'Create account');
  await page.goto('/en/me');
  await expect(page.getByTestId('no-institutions')).toBeVisible();
  await page.getByTestId('create-institution').click();
  await expect(page).toHaveURL(/\/en\/institution\/new$/);
  await noOverflow(page);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Nur Masjid ${tag}`);
  await page.locator('input[name=address]').fill('Mirpur, Dhaka');
  expect(await page.locator('input[name=mobile]').inputValue(), 'mobile prefilled from the account').toMatch(/^01\d{9}$/);
  let releaseSubmit!: () => void;
  const submitGate = new Promise<void>((resolve) => { releaseSubmit = resolve; });
  await page.route('**/en/institution/new', async (route) => {
    if (route.request().method() === 'POST') await submitGate;
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: 'Create institution', exact: true }).click();
    await expect(page.getByTestId('institution-creating')).toBeVisible();
    const placeholder = page.getByTestId('institution-creating').locator('[aria-hidden="true"] [aria-hidden="true"]').first();
    await expect(placeholder).toHaveCSS('animation-name', 'skeleton-breathe');
    await expect(page.getByRole('button', { name: 'Creating...' })).toBeDisabled();
  } finally {
    releaseSubmit();
  }

  await expect(page).toHaveURL(/\/en\/t\/nur-masjid-\d{6}/);
  await expect(page.getByTestId('tenant-name')).toHaveText(`Nur Masjid ${tag}`);
  await expect(page.getByTestId('tenant-role')).toHaveText('Institution admin');
  await expect(page.getByTestId('fund-list').locator('li')).toHaveText(['General Fund৳0.00', 'Miskin Fund৳0.00', 'Fatiha Fund৳0.00']);
  violations.push(...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)));
  expect(violations, 'no CSP violations').toEqual([]);

  // the new institution is listed on /me and opens again
  await page.goto('/en/me');
  await expect(page.getByTestId('institution-list').locator('li')).toHaveCount(1);
  await expect(page.getByTestId('institution-list')).toContainText(`Nur Masjid ${tag}`);

  // persisted state, not only the page
  const [t] = await rows('SELECT id, receipt_prefix FROM tenants WHERE name = ?', [`Nur Masjid ${tag}`]);
  expect(t!.receipt_prefix).toBe('NM' + tag[0]) // initials of the words: Nur, Masjid, first digit;
  expect((await rows('SELECT code FROM funds WHERE tenant_id = ?', [t!.id])).length).toBe(3);
  expect((await rows("SELECT id FROM audit_logs WHERE action = 'tenant.create' AND tenant_id = ?", [t!.id])).length).toBe(1);
});

test('Bangla journey: Bangla name shows in the Bangla UI, default funds in Bangla', async ({ page }) => {
  await signUpUser(page, 'bn', 'অ্যাকাউন্ট খুলুন');
  await page.goto('/bn/institution/new');
  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Al Noor ${tag}`);
  await page.locator('input[name=nameBn]').fill(`আল নূর ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/al-noor-\d{6}/);
  await expect(page.getByTestId('tenant-name')).toHaveText(`আল নূর ${tag}`);
  await expect(page.getByTestId('fund-list').locator('li')).toHaveText(['সাধারণ তহবিল৳০.০০', 'মিসকিন তহবিল৳০.০০', 'ফাতিহা তহবিল৳০.০০']);
  await noOverflow(page);
});

test('validation: field errors in the page language, nothing created, values kept', async ({ page }) => {
  await signUpUser(page, 'bn', 'অ্যাকাউন্ট খুলুন');
  await page.goto('/bn/institution/new');
  const tag = rnd(8);
  await page.locator('input[name=address]').fill(`Nowhere ${tag}`);
  await page.locator('input[name=mobile]').fill('12345');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page.getByText('এই ঘরটি পূরণ করুন').first()).toBeVisible();
  await expect(page.getByText('সঠিক তথ্য দিন')).toBeVisible();
  await expect(page.locator('input[name=mobile]')).toHaveAttribute('aria-invalid', 'true');
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);
  expect(await page.locator('input[name=mobile]').inputValue()).toBe('12345');
  expect(await rows('SELECT id FROM tenants WHERE address = ?', [`Nowhere ${tag}`]), 'nothing created').toHaveLength(0);
  await noOverflow(page);
});

test('a double tap creates ONE institution', async ({ page }) => {
  await signUpUser(page, 'en', 'Create account');
  await page.goto('/en/institution/new');
  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Twice Tapped ${tag}`);
  await page.locator('input[name=address]').fill('Dhaka');
  await page.getByRole('button', { name: 'Create institution', exact: true }).dblclick();
  await expect(page).toHaveURL(/\/en\/t\/twice-tapped-\d{6}/);
  expect((await rows('SELECT id FROM tenants WHERE name = ?', [`Twice Tapped ${tag}`])).length).toBe(1);
});

test('signed out: the page sends you to log in', async ({ page }) => {
  await page.goto('/en/institution/new');
  await expect(page).toHaveURL(/\/en\/login$/);
});

async function createViaForm(page: Page, name: string) {
  await page.goto('/en/institution/new');
  await page.locator('input[name=name]').fill(name);
  await page.locator('input[name=address]').fill('Dhaka');
  await page.getByRole('button', { name: 'Create institution', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/t\//);
}

test('landing: 0 institutions -> create form, 1 -> its workspace, 2 -> the list; same on /login when signed in', async ({ page }) => {
  const m = mobile();
  await page.goto('/en/signup');
  await page.locator('input[name=name]').fill('Router Person');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/institution\/new$/); // 0

  const tag = rnd(6);
  await createViaForm(page, `Route One ${tag}`);
  const one = new URL(page.url()).pathname;
  await expect(page.getByTestId('tenant-name')).toHaveText(`Route One ${tag}`);

  // sign out from the profile, sign in again: straight into the only institution
  await page.getByTestId('to-profile').click();
  await expect(page).toHaveURL(/\/en\/me$/);
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/login$/);
  const signIn = async () => {
    await page.goto('/en/login');
    await page.locator('input[name=identifier]').fill(m);
    await page.locator('input[name=password]').fill(PW);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
  };
  await signIn();
  await expect(page).toHaveURL(new RegExp(`${one}$`)); // 1
  await page.goto('/en/login');
  await expect(page, 'signed in: /login goes to the workspace').toHaveURL(new RegExp(`${one}$`));
  await page.goto('/en/signup');
  await expect(page, 'signed in: /signup goes to the workspace').toHaveURL(new RegExp(`${one}$`));

  // a second institution: now the list, with both
  await createViaForm(page, `Route Two ${tag}`);
  await page.getByTestId('to-profile').click();
  await expect(page).toHaveURL(/\/en\/me$/);
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/login$/);
  await signIn();
  await expect(page).toHaveURL(/\/en\/me$/); // 2
  await expect(page.getByTestId('institution-list').locator('li')).toHaveCount(2);
  await expect(page.getByTestId('create-institution')).not.toHaveClass(/bg-slate-900/); // secondary once you have some
});

test('the create form and the workspace both link back to the profile (sign out is reachable)', async ({ page }) => {
  await signUpUser(page, 'en', 'Create account');
  await page.getByTestId('to-profile').click();
  await expect(page).toHaveURL(/\/en\/me$/);
});

test('admin edits a profile, keeps old URLs working, and sees only allowed audit data', async ({ page }) => {
  await signUpUser(page, 'en', 'Create account');
  const tag = rnd(9);
  const oldSlug = `profile-${tag}`;
  const newSlug = `renamed-${tag}`;
  await page.locator('input[name=name]').fill('Original institution');
  await page.locator('input[name=address]').fill('Original address');
  await page.locator('input[name=slug]').fill(oldSlug);
  await page.getByRole('button', { name: 'Create institution', exact: true }).click();
  await expect(page).toHaveURL(`/en/t/${oldSlug}`);
  const [tenant] = await rows('SELECT id, created_by FROM tenants WHERE slug = ?', [oldSlug]);
  const id = String(tenant!.id);
  const owner = String(tenant!.created_by);
  await page.goto(`/en/t/${oldSlug}/settings`);
  await page.getByTestId('settings-nav-profile').click();
  const logo = page.getByTestId('institution-logo-file');
  const samplePng = async (color: string) => Buffer.from(await page.evaluate((fill) => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const context = canvas.getContext('2d')!;
    context.fillStyle = fill;
    context.fillRect(0, 0, 64, 64);
    return canvas.toDataURL().split(',')[1]!;
  }, color), 'base64');
  const initialVersion = await page.locator('input[name=version]').inputValue();
  await logo.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: await samplePng('#123456') });
  await expect(page.getByText('Institution logo updated.')).toBeVisible();
  const first = await (await page.request.get(`/api/institution-logo/${oldSlug}`)).body();
  await logo.setInputFiles({ name: 'new-logo.png', mimeType: 'image/png', buffer: await samplePng('#ffe080') });
  await expect.poll(async () => (await (await page.request.get(`/api/institution-logo/${oldSlug}`)).body()).equals(first)).toBe(false);
  const [stored] = await rows('SELECT logo_key FROM tenants WHERE id = ?', [id]);
  expect(stored?.logo_key).toBe(`${id}/branding/logo.webp`);
  await expect.poll(() => page.getByTestId('institution-logo-preview').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(64);
  await expect(page.locator('input[name=version]')).not.toHaveValue(initialVersion);
  await page.locator('input[name=name]').fill('Corrected institution');
  await page.locator('input[name=address]').fill('Corrected address');
  await page.locator('input[name=slug]').fill(newSlug);
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page).toHaveURL(`/en/t/${newSlug}/settings/profile?saved=1`);
  await expect(page.getByText('Profile saved.')).toBeVisible();

  await page.goto(`/en/t/${oldSlug}/settings/profile?test=1`);
  await expect(page).toHaveURL(`/en/t/${newSlug}/settings/profile?test=1`);
  await expect(page.locator('input[name=address]')).toHaveValue('Corrected address');
  await expect(page.getByTestId('shell-brand-mark')).toHaveAttribute('src', `/api/institution-logo/${newSlug}`);
  const renamedLogo = await page.request.get(`/api/institution-logo/${newSlug}`);
  expect(renamedLogo.ok()).toBe(true);
  expect(renamedLogo.headers()['content-disposition']).toContain(`${newSlug}.webp`);

  await page.goto(`/en/t/${newSlug}/entry`);
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('quick-amount-500').click();
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await page.getByTestId('entry-view-receipt-link').click();
  const receiptLogo = page.getByTestId('receipt-institution-logo');
  await expect.poll(() => receiptLogo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(64);
  await page.emulateMedia({ media: 'print' });
  await expect(receiptLogo).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByTestId('receipt-pdf-btn').click()]);
  expect((await readFile((await pdf.path())!)).includes(Buffer.from('/Subtype /Image'))).toBe(true);
  await page.goto(`/en/t/${newSlug}/settings/profile`);

  const secret = `test-sensitive-value-${tag}`;
  await rows(`INSERT INTO audit_logs (id, tenant_id, actor_user_id, action, after, created_at)
    VALUES (?,?,?,'test.private.event',?,?)`, [`audit-${tag}`, id, owner, JSON.stringify({ password: secret, memo: secret }), Date.now()]);
  await page.getByTestId('settings-nav-audit').click();
  await expect(page.getByRole('heading', { name: 'test.private.event' })).toBeVisible();
  expect(await page.content()).not.toContain(secret);
  await page.getByTestId('audit-actor-picker').fill('Test Founder');
  await page.getByRole('option', { name: /Test Founder/ }).click();
  await page.locator('select[name=action]').selectOption('tenant.profile.update');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByRole('heading', { name: 'Institution profile updated' })).toBeVisible();
  await expect(page.getByText('Previous value · Original address')).toBeVisible();
  await expect(page.getByText('New value · Corrected address')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'test.private.event' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  for (const role of ['cashier', 'collector']) {
    await rows('UPDATE memberships SET role = ? WHERE tenant_id = ? AND user_id = ?', [role, id, owner]);
    for (const setting of ['audit', 'profile']) {
      await page.goto(`/en/t/${newSlug}/settings/${setting}`);
      await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    }
  }
});

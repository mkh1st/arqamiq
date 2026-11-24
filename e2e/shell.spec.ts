import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';

/**
 * The app shell (top bar): which institution you are in, switching between institutions where you may have a
 * different role in each, language toggle that keeps the page, sign out. Real Chrome, production build.
 */
const PW = 'correct horse battery';
const rnd = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
const mobile = () => `01${3 + Math.floor(Math.random() * 7)}${rnd(8)}`;
const e164 = (m: string) => `+880${m.slice(1)}`;
const now = Date.now();

const run = async <T>(fn: (c: ReturnType<typeof createClient>) => Promise<T>) => {
  const c = createClient({ url: 'file:./e2e-auth.db' });
  try {
    await c.execute('PRAGMA busy_timeout = 15000');
    return await fn(c);
  } finally {
    c.close();
  }
};
const rows = (sql: string, args: unknown[] = []) => run(async (c) => (await c.execute({ sql, args: args as never })).rows as unknown as Record<string, unknown>[]);

test.beforeEach(async ({ page }) => {
  const ip = `192.0.2.${1 + Math.floor(Math.random() * 250)}`;
  await page.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip + '' } }));
});

/** Sign up (English), create institution A through the form, then join institution B as a cashier by SQL. */
async function twoInstitutions(page: Page) {
  const m = mobile();
  await page.goto('/en/signup');
  await page.locator('input[name=name]').fill('Shell Person');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/institution\/new$/);
  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Alpha Madrasa ${tag}`);
  await page.locator('input[name=nameBn]').fill(`আলফা মাদরাসা ${tag}`);
  await page.locator('input[name=address]').fill('Dhaka');
  await page.getByRole('button', { name: 'Create institution', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/t\/alpha-madrasa/);
  const alpha = new URL(page.url()).pathname;

  const [u] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  const owner = `u-own-${rnd(8)}`;
  const slug = `beta-${rnd(8)}`;
  await run(async (c) => {
    await c.execute({ sql: 'INSERT INTO users (id,name,email,is_super_admin,created_at,updated_at) VALUES (?,?,?,0,?,?)', args: [owner, 'Owner', `${owner}@seed.test`, now, now] as never });
    await c.execute({ sql: 'INSERT INTO tenants (id,slug,name,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', args: [`t-${slug}`, slug, `Beta Mosque ${tag}`, '+8801700000000', 'Dhaka', 'active', owner, now, now] as never });
    await c.execute({ sql: 'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', args: [`m-${slug}`, `t-${slug}`, u!.id, 'cashier', 'active', now, now] as never });
  });
  await page.reload(); // the membership was added behind the page's back (by SQL): a reload is how a real second device would see it
  return { tag, alpha, beta: `/en/t/${slug}`, m };
}

const noOverflow = async (page: Page) => {
  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);
};

test('the bar is on signed-in pages only; the title is the app name outside an institution and the institution inside', async ({ page }) => {
  await page.goto('/en/login');
  await expect(page.getByTestId('shell-trigger')).toHaveCount(0);
  await page.goto('/en');
  await expect(page.getByTestId('shell-trigger')).toHaveCount(0);

  const { tag, alpha } = await twoInstitutions(page);
  await expect(page.getByTestId('shell-title')).toHaveText(`Alpha Madrasa ${tag}`);
  await page.goto('/en/me');
  await expect(page.getByTestId('shell-title')).toHaveText('ArqamiQ');
  await page.goto('/en/institution/new');
  await expect(page.getByTestId('shell-title')).toHaveText('ArqamiQ');
  await page.goto(alpha);
  await expect(page.getByTestId('shell-title')).toHaveText(`Alpha Madrasa ${tag}`);
});

test('switch between two institutions, each with its own role; the menu closes and the title follows', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (m) => /Content Security Policy/i.test(m.text()) && violations.push(m.text()));
  const { tag, alpha, beta } = await twoInstitutions(page);

  await page.getByTestId('shell-trigger').click();
  await expect(page.getByTestId('shell-menu')).toBeVisible();
  const items = page.getByTestId('shell-institution');
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: `Alpha Madrasa ${tag}` })).toContainText('Institution admin');
  await expect(items.filter({ hasText: `Beta Mosque ${tag}` })).toContainText('Cashier');
  await expect(items.filter({ hasText: `Alpha Madrasa ${tag}` })).toHaveAttribute('aria-current', 'page');

  await items.filter({ hasText: `Beta Mosque ${tag}` }).click();
  await expect(page).toHaveURL(new RegExp(`${beta}$`));
  await expect(page.getByTestId('shell-menu')).toHaveCount(0);
  await expect(page.getByTestId('shell-title')).toHaveText(`Beta Mosque ${tag}`);
  await expect(page.getByTestId('tenant-role')).toHaveText('Cashier'); // the role of THIS institution, not the other

  await page.getByTestId('shell-trigger').click();
  await expect(page.getByTestId('shell-institution').filter({ hasText: `Beta Mosque ${tag}` })).toHaveAttribute('aria-current', 'page');
  await page.getByTestId('shell-institution').filter({ hasText: `Alpha Madrasa ${tag}` }).click();
  await expect(page).toHaveURL(new RegExp(`${alpha}$`));
  await expect(page.getByTestId('tenant-role')).toHaveText('Institution admin');
  expect(violations, 'no CSP violations').toEqual([]);
});

test('Escape and a tap outside close the menu; the trigger reports its state', async ({ page }) => {
  await twoInstitutions(page);
  const trigger = page.getByTestId('shell-trigger');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('shell-menu')).toHaveCount(0);
  await trigger.click();
  const vp = page.viewportSize()!;
  await page.mouse.click(vp.width - 4, vp.height - 4); // a tap well away from the menu
  await expect(page.getByTestId('shell-menu')).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

test('language toggle keeps the same page and shows the Bangla name', async ({ page }) => {
  const { tag, alpha } = await twoInstitutions(page);
  await expect(page.getByTestId('shell-language')).toHaveText('বাংলা'); // each language is named in its own language
  await page.getByTestId('shell-language').click();
  await expect(page).toHaveURL(new RegExp(alpha.replace('/en/', '/bn/') + '$'));
  await expect(page.getByTestId('shell-title')).toHaveText(`আলফা মাদরাসা ${tag}`);
  await expect(page.getByTestId('shell-language')).toHaveText('English');
  await page.getByTestId('shell-trigger').click();
  await expect(page.getByTestId('shell-profile')).toContainText('প্রোফাইল');
});

test('sign out from the menu ends the session', async ({ page }) => {
  const { m } = await twoInstitutions(page);
  const [u] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-signout').click();
  await expect(page).toHaveURL(/\/en\/login$/);
  expect((await rows('SELECT id FROM sessions WHERE user_id = ?', [u!.id])).length, 'session row deleted').toBe(0);
  await expect(page.getByTestId('shell-trigger')).toHaveCount(0);
});

test('profile and create-institution entries lead where they say', async ({ page }) => {
  await twoInstitutions(page);
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-profile').click();
  await expect(page).toHaveURL(/\/en\/me$/);
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-create').click();
  await expect(page).toHaveURL(/\/en\/institution\/new$/);
});

test('mobile layout: bar and open menu fit the screen, targets are at least 44px, bar stays on top', async ({ page }) => {
  await twoInstitutions(page);
  const vw = page.viewportSize()!.width;
  await noOverflow(page);
  for (const id of ['shell-trigger', 'shell-language']) {
    const b = (await page.getByTestId(id).boundingBox())!;
    expect(b.height, `${id} height`).toBeGreaterThanOrEqual(44);
    expect(b.x, `${id} left`).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width, `${id} right`).toBeLessThanOrEqual(vw);
  }
  await page.getByTestId('shell-trigger').click();
  const menu = (await page.getByTestId('shell-menu').boundingBox())!;
  expect(menu.x).toBeGreaterThanOrEqual(0);
  expect(menu.x + menu.width).toBeLessThanOrEqual(vw);
  for (const el of await page.getByTestId('shell-menu').locator('a, button').all()) {
    expect((await el.boundingBox())!.height, 'menu row height').toBeGreaterThanOrEqual(44);
  }
  await noOverflow(page);
  await page.keyboard.press('Escape');

  // sticky: still visible after scrolling a long page
  await page.evaluate(() => document.body.style.setProperty('min-height', '3000px'));
  await page.evaluate(() => window.scrollTo(0, 800));
  await expect(page.getByTestId('shell-trigger')).toBeInViewport();
});

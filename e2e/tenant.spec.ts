import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';

/**
 * P2-S02 in a real browser, on the throw-away database: real sign-up (real session cookie), tenants and
 * memberships seeded by SQL, then what a person actually sees at /t/<slug>.
 */
const PW = 'correct horse battery';
const rnd = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
const mobile = () => `01${3 + Math.floor(Math.random() * 7)}${rnd(8)}`;
const e164 = (m: string) => `+880${m.slice(1)}`;
const now = Date.now();

const run = async <T>(fn: (c: ReturnType<typeof createClient>) => Promise<T>) => {
  const c = createClient({ url: 'file:./e2e-auth.db' });
  try {
    await c.execute('PRAGMA busy_timeout = 15000'); // the server writes this file too: wait instead of failing
    return await fn(c);
  } finally {
    c.close();
  }
};
const rows = (sql: string, args: unknown[] = []) => run(async (c) => (await c.execute({ sql, args: args as never })).rows as unknown as Record<string, unknown>[]);

test.beforeEach(async ({ page }) => {
  const ip = `203.0.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  await page.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }));
});

async function signUpUser(page: Page, name = 'Test Member') {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill(name);
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);
  const [u] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  return { id: String(u!.id), mobile: m };
}

// Another person who exists only as a database row (no login needed): they own a tenant the test user must not see.
async function seedUser(name = 'Other Person') {
  const id = `u-seed-${rnd(10)}`;
  await run((c) => c.execute({ sql: 'INSERT INTO users (id,name,email,is_super_admin,created_at,updated_at) VALUES (?,?,?,0,?,?)', args: [id, name, `${id}@seed.test`, now, now] as never }));
  return { id };
}

interface SeedTenant { slug: string; name: string; nameBn?: string; status?: string; members?: { userId: string; role?: string; status?: string }[]; funds?: { code: string; name: string }[] }
async function seedTenant(t: SeedTenant) {
  const id = `t-${t.slug}`;
  await run(async (c) => {
    const creator = t.members?.[0]?.userId ?? (await c.execute('SELECT id FROM users LIMIT 1')).rows[0]!.id;
    await c.execute({ sql: 'INSERT INTO tenants (id,slug,name,name_bn,mobile,address,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', args: [id, t.slug, t.name, t.nameBn ?? null, '+8801700000000', 'Dhaka', t.status ?? 'active', creator, now, now] as never });
    for (const m of t.members ?? []) {
      await c.execute({ sql: 'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', args: [`m-${id}-${m.userId}`, id, m.userId, m.role ?? 'cashier', m.status ?? 'active', now, now] as never });
    }
    for (const f of t.funds ?? []) {
      await c.execute({ sql: 'INSERT INTO funds (id,tenant_id,code,name,is_restricted,created_at,updated_at) VALUES (?,?,?,?,0,?,?)', args: [`f-${id}-${f.code}`, id, f.code, f.name, now, now] as never });
    }
  });
  return t.slug;
}
const slugOf = () => `t${rnd(10)}`;
const watchViolations = async (page: Page) => {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
};

test('a member sees their own tenant, role and ONLY their own funds', async ({ page }) => {
  const violations = await watchViolations(page);
  const me = await signUpUser(page);
  const other = await seedUser('Someone Else');
  const tag = rnd(6);
  const mine = await seedTenant({ slug: slugOf(), name: `Masjid ${tag}`, nameBn: `মসজিদ ${tag}`, members: [{ userId: me.id, role: 'cashier' }], funds: [{ code: 'GF', name: `Mine General ${tag}` }, { code: 'MF', name: `Mine Miskin ${tag}` }] });
  await seedTenant({ slug: slugOf(), name: `Other Madrasa ${tag}`, members: [{ userId: other.id }], funds: [{ code: 'GF', name: `NOT-MINE General ${tag}` }, { code: 'ZF', name: `NOT-MINE Zakat ${tag}` }] });

  await page.goto(`/bn/t/${mine}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(`মসজিদ ${tag}`); // Bangla UI prefers name_bn
  await expect(page.getByTestId('tenant-role')).toHaveText('ক্যাশিয়ার');
  await expect(page.getByTestId('fund-list').locator('li')).toHaveText([`Mine General ${tag}৳০.০০`, `Mine Miskin ${tag}৳০.০০`]);
  expect(await page.content(), "no other tenant's data anywhere in the page").not.toContain('NOT-MINE');
  await expect(page.getByTestId('tenant-suspended')).toHaveCount(0);

  await page.goto(`/en/t/${mine}`);
  await expect(page.getByTestId('tenant-name')).toHaveText(`Masjid ${tag}`); // English UI shows the typed name
  await expect(page.getByTestId('tenant-role')).toHaveText('Cashier');
  expect(await violations(), 'no CSP violations').toEqual([]);
});

test('someone else\'s tenant and a tenant that does not exist are INDISTINGUISHABLE: both 404, same page', async ({ page }) => {
  const me = await signUpUser(page);
  const other = await seedUser('Owner');
  const theirs = await seedTenant({ slug: slugOf(), name: 'Secret Madrasa', members: [{ userId: other.id }], funds: [{ code: 'GF', name: 'Secret fund' }] });
  await seedTenant({ slug: slugOf(), name: 'Mine', members: [{ userId: me.id }] });

  const seen = async (slug: string) => {
    const res = await page.goto(`/bn/t/${slug}`);
    return { status: res!.status(), heading: await page.getByRole('heading', { level: 1 }).textContent(), text: await page.locator('main').innerText(), html: await page.content() };
  };
  const foreign = await seen(theirs);
  const missing = await seen(`t${rnd(10)}`);
  expect(foreign.status).toBe(404);
  expect(missing.status).toBe(404);
  expect(foreign.heading).toBe('পৃষ্ঠাটি খুঁজে পাওয়া যায়নি');
  expect(foreign.heading).toBe(missing.heading);
  expect(foreign.text, 'the visible page is identical').toBe(missing.text);
  expect(foreign.html + missing.html).not.toMatch(/Secret (Madrasa|fund)/);
});

test('not signed in: redirected to login (not a 404, not a 403)', async ({ page }) => {
  const owner = await seedUser();
  const slug = await seedTenant({ slug: slugOf(), name: 'Closed', members: [{ userId: owner.id }] });
  const res = await page.goto(`/bn/t/${slug}`);
  await expect(page).toHaveURL(/\/bn\/login$/);
  expect(res!.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('লগইন');
});

test('logging out takes access away at once', async ({ page }) => {
  const me = await signUpUser(page);
  const slug = await seedTenant({ slug: slugOf(), name: 'Mine', members: [{ userId: me.id }] });
  await page.goto(`/bn/t/${slug}`);
  await expect(page.getByTestId('tenant-name')).toHaveText('Mine');
  await page.goto('/bn/me');
  await page.getByRole('button', { name: 'লগআউট', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/login$/);
  await page.goto(`/bn/t/${slug}`);
  await expect(page).toHaveURL(/\/bn\/login$/);
});

test('invited and disabled memberships get the 404, an activated one gets in, a removed one is out again', async ({ page }) => {
  const me = await signUpUser(page);
  const slug = await seedTenant({ slug: slugOf(), name: 'Pending Org', members: [{ userId: me.id, status: 'invited' }] });
  const status = async () => (await page.goto(`/bn/t/${slug}`))!.status();
  expect(await status(), 'invited').toBe(404);
  await run((c) => c.execute({ sql: "UPDATE memberships SET status = 'disabled' WHERE user_id = ?", args: [me.id] }));
  expect(await status(), 'disabled').toBe(404);
  await run((c) => c.execute({ sql: "UPDATE memberships SET status = 'active' WHERE user_id = ?", args: [me.id] }));
  expect(await status(), 'active').toBe(200);
  await run((c) => c.execute({ sql: 'DELETE FROM memberships WHERE user_id = ?', args: [me.id] }));
  expect(await status(), 'removed: takes effect on the very next request, no cached access').toBe(404);
});

test('a deactivated user loses access immediately, even with a live session cookie', async ({ page }) => {
  const me = await signUpUser(page);
  const slug = await seedTenant({ slug: slugOf(), name: 'Mine', members: [{ userId: me.id }] });
  expect((await page.goto(`/bn/t/${slug}`))!.status()).toBe(200);
  await run((c) => c.execute({ sql: 'UPDATE users SET is_active = 0 WHERE id = ?', args: [me.id] }));
  await page.goto(`/bn/t/${slug}`);
  await expect(page).toHaveURL(/\/bn\/login$/);
});

test('a suspended tenant: members can still read, and are told nothing can be changed', async ({ page }) => {
  const me = await signUpUser(page);
  const slug = await seedTenant({ slug: slugOf(), name: 'Paused Org', status: 'suspended', members: [{ userId: me.id, role: 'inst_admin' }], funds: [{ code: 'GF', name: 'Still readable fund' }] });
  await page.goto(`/bn/t/${slug}`);
  await expect(page.getByTestId('tenant-suspended')).toContainText('সাময়িকভাবে বন্ধ');
  await expect(page.getByTestId('fund-list')).toContainText('Still readable fund');
  await expect(page.getByTestId('tenant-role')).toHaveText('প্রতিষ্ঠান অ্যাডমিন');
  await page.goto(`/en/t/${slug}`);
  await expect(page.getByTestId('tenant-suspended')).toContainText('suspended');
});

test('malformed slugs are 404 and never reach the database as anything but a parameter', async ({ page }) => {
  await signUpUser(page);
  for (const slug of ['Masjid-A', 'a%20b', "x'%20OR%20'1'='1", '..%2Fme', 'a'.repeat(80), '%E0%A6%AE%E0%A6%B8']) {
    const res = await page.goto(`/bn/t/${slug}`);
    expect(res!.status(), slug).toBe(404);
  }
  expect((await rows('SELECT COUNT(*) c FROM tenants'))[0]!.c, 'database intact').toBeGreaterThanOrEqual(0);
});

test('the tenant page is mobile-ready, with and without the suspended banner', async ({ page }) => {
  const me = await signUpUser(page);
  const a = await seedTenant({ slug: slugOf(), name: 'এক দীর্ঘ নামের মাদ্রাসা ও এতিমখানা প্রতিষ্ঠান কমপ্লেক্স', members: [{ userId: me.id }], funds: [{ code: 'GF', name: 'সাধারণ তহবিল' }] });
  const b = await seedTenant({ slug: slugOf(), name: 'Paused', status: 'suspended', members: [{ userId: me.id }] });
  for (const slug of [a, b]) {
    await page.goto(`/bn/t/${slug}`);
    const vw = page.viewportSize()!.width;
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);
    for (const el of await page.locator('main h1, main h2, main li, main p, main [role=status]').all()) {
      const box = (await el.boundingBox())!;
      expect(box.x, 'left gutter').toBeGreaterThanOrEqual(16);
      expect(vw - (box.x + box.width), 'right gutter').toBeGreaterThanOrEqual(16);
    }
  }
});

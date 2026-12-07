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

async function setupAdmin(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('ব্যবহারকারী অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Users Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`সদস্য প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/users-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  const fs = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [ten!.id]);
  return {
    slug,
    tenantId: String(ten!.id),
    adminId: String(usr!.id),
    adminMobile: m,
    gfId: String(fs.find((f) => f.code === 'GF')!.id),
    mfId: String(fs.find((f) => f.code === 'MF')!.id),
  };
}

test('admin creates collector with temp password (forced change), invites existing user (accept on /me), and resolves ADMIN_CHANGE_BLOCKED', async ({ page }) => {
  const violations = await watchViolations(page);
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  // Pre-create an existing user who will receive an invitation later
  const existingMobile = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('বিদ্যমান সহ-অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(existingMobile);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-signout').click();
  await expect(page).toHaveURL(/\/bn\/login$/);

  // Admin signs up & creates institution
  const info = await setupAdmin(page);
  const vw = page.viewportSize()!.width;

  await page.goto(`/bn/t/${info.slug}/settings`);
  await page.getByTestId('settings-nav-users').click();
  await expect(page).toHaveURL(new RegExp(`/bn/t/${info.slug}/settings/users$`));
  await expect(page.getByTestId('users-settings-title')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  for (const tid of ['settings-nav-master', 'settings-nav-users', 'add-member-btn']) {
    const box = (await page.getByTestId(tid).boundingBox())!;
    expect(box.height, `${tid} height >= 44`).toBeGreaterThanOrEqual(44);
  }

  // 1. Admin creates a brand-new collector with 6-digit temp password & DONATION scope -> auto-opens WhatsApp
  const collectorMobile = mobile();
  await page.evaluate(() => {
    const opened: string[] = [];
    (window as unknown as { __waOpened: string[] }).__waOpened = opened;
    window.open = ((url?: string | URL) => {
      if (url) opened.push(String(url));
      return null;
    }) as typeof window.open;
  });
  await page.getByTestId('add-member-btn').click();
  await page.locator('input[name=mobile]').fill(collectorMobile);
  await page.locator('input[name=name]').fill('নতুন আদায়কারী');
  await page.getByTestId('add-role-collector').click();
  await page.getByLabel('চাঁদা/দান').check();
  await page.getByTestId('add-member-submit').click();

  await expect(page.getByTestId('temp-password-sheet')).toBeVisible();
  await expect(page.getByTestId('invite-brand-mark')).toBeVisible();
  await expect(page.getByTestId('invite-login-url')).toContainText('/bn/login');
  const tempPassword = (await page.getByTestId('temp-password-value').innerText()).trim();
  expect(tempPassword).toMatch(/^\d{6}$/);

  const autoOpenedUrls = await page.evaluate(() => (window as unknown as { __waOpened: string[] }).__waOpened);
  expect(autoOpenedUrls).toHaveLength(1);
  const waHref = autoOpenedUrls[0]!;
  expect(waHref).toMatch(new RegExp(`^https://wa\\.me/880${collectorMobile.slice(1)}\\?text=`));
  const waText = decodeURIComponent(waHref.split('?text=')[1]!);
  expect(waText).toContain('/bn/login');
  expect(waText).toContain(tempPassword);
  expect(waText).toContain(e164(collectorMobile));
  await expect(page.getByTestId('open-whatsapp-invite')).toHaveAttribute('href', waHref);

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: ShareData) => document.body.setAttribute('data-invite-text', data.text ?? ''),
    });
  });
  await page.getByTestId('share-staff-invite').click();
  await expect(page.locator('body')).toHaveAttribute('data-invite-text', /https?:\/\//);
  expect(await page.locator('body').getAttribute('data-invite-text')).toContain(tempPassword);
  expect(await page.locator('body').getAttribute('data-invite-text')).toContain(e164(collectorMobile));
  expect((await page.request.get('/downloads/ArqamiQ.apk')).ok()).toBe(true);
  await page.getByTestId('temp-password-done-btn').click();
  await expect(page.getByTestId('temp-password-sheet')).toHaveCount(0);

  // 2. Admin invites the existing user as inst_admin -> auto-opens WhatsApp too
  await page.getByTestId('add-member-btn').click();
  await page.locator('input[name=mobile]').fill(existingMobile);
  await page.getByTestId('add-role-inst_admin').click();
  await page.getByTestId('add-member-submit').click();
  await expect(page.getByTestId('users-status-banner')).toContainText('আমন্ত্রণ পাঠানো হয়েছে');
  const afterInviteUrls = await page.evaluate(() => (window as unknown as { __waOpened: string[] }).__waOpened);
  expect(afterInviteUrls).toHaveLength(2);
  expect(afterInviteUrls[1]).toMatch(new RegExp(`^https://wa\\.me/880${existingMobile.slice(1)}\\?text=`));
  expect(decodeURIComponent(afterInviteUrls[1]!.split('?text=')[1]!)).toContain('/bn/login');

  // 3. New collector logs in -> forced to /bn/change-password -> cannot bypass to /t/[slug] -> sets new password -> sees only DONATION head on /entry
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-signout').click();
  await expect(page).toHaveURL(/\/bn\/login$/);

  await page.locator('input[name=identifier]').fill(collectorMobile);
  await page.locator('input[name=password]').fill(tempPassword);
  await page.getByRole('button', { name: 'লগইন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/change-password$/);

  // Gate holds if user tries visiting tenant URL directly
  await page.goto(`/bn/t/${info.slug}`);
  await expect(page).toHaveURL(/\/bn\/change-password$/);

  const newColPw = 'collector-new-pass-1';
  await page.locator('input[name=currentPassword]').fill(tempPassword);
  await page.locator('input[name=newPassword]').fill(newColPw);
  await page.locator('input[name=confirmPassword]').fill(newColPw);
  await page.getByTestId('change-pw-submit').click();
  await expect(page).toHaveURL(new RegExp(`/bn/t/${info.slug}$`));

  await page.goto(`/bn/t/${info.slug}/entry`);
  await expect(page.getByTestId('head-chip-DONATION')).toBeVisible();
  await expect(page.getByTestId('head-chip-OFFICE_INCOME')).toHaveCount(0);

  // 4. Existing user signs in -> accepts invitation on /bn/me -> accesses settings/users
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-signout').click();
  await expect(page).toHaveURL(/\/bn\/login$/);

  await page.locator('input[name=identifier]').fill(existingMobile);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'লগইন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/me$/);

  await expect(page.getByTestId('invitations-section')).toBeVisible();
  const [invRow] = await rows(
    'SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ? AND u.mobile = ?',
    [info.tenantId, e164(existingMobile)],
  );
  const invId = String(invRow!.id);
  await page.getByTestId(`accept-invite-${invId}`).click();
  await expect(page.getByTestId('invitation-status')).toBeVisible();

  // 5. Seed a pending restricted transfer -> try to demote the other admin -> ADMIN_CHANGE_BLOCKED -> click cancel -> demotion succeeds!
  const iftId = `ift-e2e-${rnd(6)}`;
  const [admMemRow] = await rows('SELECT id FROM memberships WHERE tenant_id = ? AND user_id = ?', [info.tenantId, info.adminId]);
  const firstAdminMemId = String(admMemRow!.id);

  await run(async (c) => {
    const laMf = `la-mf-${rnd(6)}`;
    const laGf = `la-gf-${rnd(6)}`;
    const now = Date.now();
    await c.execute({
      sql: 'INSERT OR IGNORE INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,payment_method_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,0,?)',
      args: [laMf, info.tenantId, info.mfId, 'asset_cash', null, null, `${info.mfId}:asset_cash:-`, 'MF Cash', now] as never,
    });
    await c.execute({
      sql: 'INSERT OR IGNORE INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,payment_method_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,0,?)',
      args: [laGf, info.tenantId, info.gfId, 'asset_cash', null, null, `${info.gfId}:asset_cash:-`, 'GF Cash', now] as never,
    });
    const [mfAcc] = (await c.execute({ sql: 'SELECT id FROM ledger_accounts WHERE tenant_id = ? AND key = ?', args: [info.tenantId, `${info.mfId}:asset_cash:-`] as never })).rows;
    const [gfAcc] = (await c.execute({ sql: 'SELECT id FROM ledger_accounts WHERE tenant_id = ? AND key = ?', args: [info.tenantId, `${info.gfId}:asset_cash:-`] as never })).rows;
    await c.execute({
      sql: "INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,tamleek_note,status,requested_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,'pending_approval',?,?)",
      args: [iftId, info.tenantId, info.mfId, info.gfId, mfAcc!.id, gfAcc!.id, 10_000, 'Rebalance fund', 'Tamleek completed with eligible person', info.adminId, now] as never,
    });
  });

  await page.goto(`/bn/t/${info.slug}/settings/users`);
  await page.getByTestId(`edit-role-${firstAdminMemId}`).click();
  await page.getByTestId('pick-role-cashier').click();
  await page.getByTestId('role-save-btn').click();

  await expect(page.getByTestId('role-form-error')).toBeVisible();
  await page.getByTestId(`sheet-cancel-transfer-${iftId}`).click();
  await expect(page.getByTestId('users-status-banner')).toBeVisible();

  await page.getByTestId('role-save-btn').click();
  await expect(page.getByTestId(`member-role-${firstAdminMemId}`)).toHaveText('ক্যাশিয়ার');

  expect(consoleErrors, 'no console errors').toEqual([]);
  expect(await violations(), 'no CSP violations').toEqual([]);
});

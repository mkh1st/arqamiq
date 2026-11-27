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
  await page.route('**/*', (route) =>
    route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': `${ip}` } }),
  );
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

async function seedIncome(
  tenantId: string,
  userId: string,
  fundId: string,
  headId: string,
  pmId: string,
  amount: number,
) {
  const ts = Date.now();
  const entryId = `je-seed-${rnd(10)}`;
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const fy = Number(today.slice(0, 4));
  await run(async (c) => {
    const cashKey = `${fundId}:asset_cash:-`;
    const headKey = `${fundId}:income:${headId}`;
    await c.execute({
      sql: 'INSERT OR IGNORE INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,payment_method_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,0,?)',
      args: [`la-${rnd(10)}`, tenantId, fundId, 'asset_cash', null, null, cashKey, 'Cash', ts] as never,
    });
    await c.execute({
      sql: 'INSERT OR IGNORE INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,payment_method_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,0,?)',
      args: [`la-${rnd(10)}`, tenantId, fundId, 'income', headId, null, headKey, 'Income', ts] as never,
    });
    const [cashAcc] = (
      await c.execute({ sql: 'SELECT id FROM ledger_accounts WHERE tenant_id = ? AND key = ?', args: [tenantId, cashKey] as never })
    ).rows as unknown as { id: string }[];
    const [headAcc] = (
      await c.execute({ sql: 'SELECT id FROM ledger_accounts WHERE tenant_id = ? AND key = ?', args: [tenantId, headKey] as never })
    ).rows as unknown as { id: string }[];

    await c.execute({
      sql: "INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,head_id,payment_method_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at) VALUES (?,?,'income','draft',?,?,?,?,?, ?,0,?,?,?,?)",
      args: [entryId, tenantId, today, fy, fundId, headId, pmId, amount, `k-${entryId}`, userId, userId, ts] as never,
    });
    await c.execute({
      sql: 'INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES (?,?,?,?,?,?,?,?,?)',
      args: [`l1-${entryId}`, tenantId, entryId, 1, cashAcc!.id, fundId, null, amount, 0] as never,
    });
    await c.execute({
      sql: 'INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES (?,?,?,?,?,?,?,?,?)',
      args: [`l2-${entryId}`, tenantId, entryId, 2, headAcc!.id, fundId, headId, 0, amount] as never,
    });
    await c.execute({
      sql: "UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = ?",
      args: [ts, entryId] as never,
    });
  });
}

test('direct GF->FF, restricted MF->GF solo_admin, and 2nd-admin maker_checker transfers across mobile & desktop', async ({
  page,
}) => {
  const violations = await watchViolations(page);
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  // 1. Pre-create a second user who will later join as 2nd inst_admin for maker_checker
  const admin2Mobile = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('দ্বিতীয় অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(admin2Mobile);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-signout').click();
  await expect(page).toHaveURL(/\/bn\/login$/);

  // 2. Primary admin signs up & creates institution
  const admin1Mobile = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('প্রথম অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(admin1Mobile);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Transfer Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`স্থানান্তর প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/transfer-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [u1] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(admin1Mobile)]);
  const [u2] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(admin2Mobile)]);
  const tenantId = String(ten!.id);
  const admin1Id = String(u1!.id);
  const admin2Id = String(u2!.id);

  const fRows = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  const hRows = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
  const [pmCash] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);

  const gfId = String(fRows.find((f) => f.code === 'GF')!.id);
  const mfId = String(fRows.find((f) => f.code === 'MF')!.id);
  const ffId = String(fRows.find((f) => f.code === 'FF')!.id);
  const donHeadId = String(hRows.find((h) => h.code === 'DONATION')!.id);
  const cashId = String(pmCash!.id);

  // Seed ৳1,000 in GF Cash and ৳800 in MF Cash
  await seedIncome(tenantId, admin1Id, gfId, donHeadId, cashId, 100_000);
  await seedIncome(tenantId, admin1Id, mfId, donHeadId, cashId, 80_000);

  // 3. Navigate to Transfers via desktop sidebar or mobile More sheet
  const vw = page.viewportSize()!.width;
  if (vw >= 1024) {
    await page.getByTestId('side-transfers').click();
  } else {
    await page.getByTestId('nav-more').click();
    await page.getByTestId('more-transfers').click();
  }
  await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/transfers$`));
  await expect(page.getByTestId('transfers-title')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  const newBtnBox = (await page.getByTestId('new-transfer-btn').boundingBox())!;
  expect(newBtnBox.height, 'new-transfer-btn height >= 44').toBeGreaterThanOrEqual(44);

  // 4. Direct GF -> FF transfer (৳200)
  await page.getByTestId('new-transfer-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  await page.getByTestId('transfer-from-fund').selectOption(gfId);
  await page.getByTestId('transfer-to-fund').selectOption(ffId);
  await page.getByTestId('transfer-amount').fill('200');
  await page.getByTestId('transfer-reason').fill('সাধারণ তহবিল হতে ফাতিহা ব্যয় সমন্বয়');
  await page.getByTestId('transfer-submit-btn').click();

  await expect(page.getByTestId('transfers-banner')).toBeVisible();
  await expect(page.getByTestId('transfer-history-section')).toContainText('সরাসরি');

  // Verify Σ equity_interfund = 0 in DB
  const [eqSum] = await rows(
    "SELECT COALESCE(SUM(balance),0) AS s FROM ledger_accounts WHERE tenant_id = ? AND type = 'equity_interfund'",
    [tenantId],
  );
  expect(Number(eqSum!.s)).toBe(0);

  // 5. Restricted MF -> GF transfer as solo_admin with Tamleek note
  await page.getByTestId('new-transfer-btn').click();
  await page.getByTestId('transfer-from-fund').selectOption(mfId);
  await page.getByTestId('transfer-to-fund').selectOption(gfId);
  await expect(page.getByTestId('tamleek-shariah-warning')).toBeVisible();
  await page.getByTestId('transfer-amount').fill('150');
  await page.getByTestId('transfer-reason').fill('মিসকিন হতে সাধারণ তহবিল সমন্বয়');
  await page.getByTestId('transfer-tamleek-note').fill('হকদার এতিম ছাত্রের মালিকানায় তামলীক সম্পন্ন হয়েছে');
  await page.getByTestId('transfer-submit-btn').click();

  await expect(page.getByTestId('pending-transfers-section')).toBeVisible();
  const [soloRow] = await rows(
    "SELECT id FROM interfund_transfers WHERE tenant_id = ? AND status = 'pending_approval'",
    [tenantId],
  );
  const soloId = String(soloRow!.id);

  // Approve button >= 44px & solo_admin confirmation works
  const approveBox = (await page.getByTestId(`approve-transfer-${soloId}`).boundingBox())!;
  expect(approveBox.height, 'approve button height >= 44').toBeGreaterThanOrEqual(44);
  await page.getByTestId(`approve-transfer-${soloId}`).click();
  await expect(page.getByTestId('solo-admin-confirm-notice')).toBeVisible();
  await page.getByTestId('approve-confirm-btn').click();

  await expect(page.getByTestId(`transfer-card-${soloId}`)).toBeVisible();
  await expect(page.getByTestId(`transfer-mode-${soloId}`)).toHaveText('একক অ্যাডমিন');

  // 6. Add 2nd active inst_admin in DB -> request restricted transfer -> self-approve hidden -> 2nd admin approves
  await run(async (c) => {
    const now = Date.now();
    await c.execute({
      sql: 'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      args: [`mem-e2e-adm2-${rnd(6)}`, tenantId, admin2Id, 'inst_admin', 'active', now, now] as never,
    });
  });

  await page.reload();
  await page.getByTestId('new-transfer-btn').click();
  await page.getByTestId('transfer-from-fund').selectOption(mfId);
  await page.getByTestId('transfer-to-fund').selectOption(gfId);
  await page.getByTestId('transfer-amount').fill('100');
  await page.getByTestId('transfer-reason').fill('মেকার চেকার যাচাই স্থানান্তর');
  await page.getByTestId('transfer-tamleek-note').fill('হকদার ব্যক্তির নিকট তামলীক রসিদসহ হস্তান্তর সম্পন্ন');
  await page.getByTestId('transfer-submit-btn').click();

  await expect(page.getByTestId('pending-transfers-section')).toBeVisible();
  const [mcRow] = await rows(
    "SELECT id FROM interfund_transfers WHERE tenant_id = ? AND status = 'pending_approval'",
    [tenantId],
  );
  const mcId = String(mcRow!.id);

  // Self-approve button is hidden for requester, helper notice is shown
  await expect(page.getByTestId(`approve-transfer-${mcId}`)).toHaveCount(0);
  await expect(page.getByTestId(`maker-checker-notice-${mcId}`)).toBeVisible();

  // Sign out and log in as 2nd admin -> Approve & verify maker_checker
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-signout').click();
  await expect(page).toHaveURL(/\/bn\/login$/);

  await page.locator('input[name=identifier]').fill(admin2Mobile);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'লগইন', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}$`));

  await page.goto(`/bn/t/${slug}/transfers`);
  await expect(page.getByTestId(`approve-transfer-${mcId}`)).toBeVisible();
  await page.getByTestId(`approve-transfer-${mcId}`).click();
  await page.getByTestId('approve-note-input').fill('দ্বিতীয় অ্যাডমিন কর্তৃক যাচাইকৃত');
  await page.getByTestId('approve-confirm-btn').click();

  await expect(page.getByTestId(`transfer-card-${mcId}`)).toBeVisible();
  await expect(page.getByTestId(`transfer-mode-${mcId}`)).toHaveText('মেকার-চেকার');

  const [dbMc] = await rows(
    'SELECT status, approval_mode, admin_count_at_approval FROM interfund_transfers WHERE id = ?',
    [mcId],
  );
  expect(dbMc!.status).toBe('posted');
  expect(dbMc!.approval_mode).toBe('maker_checker');
  expect(Number(dbMc!.admin_count_at_approval)).toBe(2);

  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll at end').toBeLessThanOrEqual(vw);
  expect(consoleErrors, 'no console errors').toEqual([]);
  expect(await violations(), 'no CSP violations').toEqual([]);
});

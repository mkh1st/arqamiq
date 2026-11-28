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

async function seedCashIncome(
  tenantId: string,
  userId: string,
  fundId: string,
  headId: string,
  pmId: string,
  amount: number,
) {
  const ts = Date.now();
  const entryId = `je-bm-${rnd(10)}`;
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

test('cash -> bank deposit, bank -> cash withdraw, overdraw block, and reversal across mobile & desktop', async ({
  page,
}) => {
  const violations = await watchViolations(page);
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  // 1. Sign up & create institution
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('ব্যাংক অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Bank Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`ব্যাংক প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/bank-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  const tenantId = String(ten!.id);
  const userId = String(usr!.id);

  const fRows = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  const hRows = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
  const [pmCash] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);

  const gfId = String(fRows.find((f) => f.code === 'GF')!.id);
  const donHeadId = String(hRows.find((h) => h.code === 'DONATION')!.id);
  const cashId = String(pmCash!.id);

  // Add a Bank payment method and seed ৳2,000 in GF Cash
  const bankPmId = `pm-bank-${rnd(8)}`;
  await run((c) =>
    c.execute({
      sql: 'INSERT INTO payment_methods (id,tenant_id,type,label,account_number,is_active,created_at) VALUES (?,?,?,?,?,1,?)',
      args: [bankPmId, tenantId, 'bank', 'ইসলামী ব্যাংক', '1234', Date.now()] as never,
    }),
  );
  await seedCashIncome(tenantId, userId, gfId, donHeadId, cashId, 200_000);

  // 2. Open /bank and check mobile layout / touch targets
  await page.goto(`/bn/t/${slug}/bank`);
  await expect(page.getByTestId('bank-move-title')).toBeVisible();

  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  const amountInput = page.getByTestId('bank-amount-input');
  const fontSize = await amountInput.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(fontSize).toBeGreaterThanOrEqual(16);

  const reviewBtn = page.getByTestId('bank-review-btn');
  const reviewBox = (await reviewBtn.boundingBox())!;
  expect(reviewBox.height).toBeGreaterThanOrEqual(44);

  // Initial GF balances: Cash = ৳২,০০০.০০, Bank = ৳০.০০, Total liquid = ৳২,০০০.০০
  await expect(page.getByTestId('bank-acc-bal-cash')).toContainText('২,০০০.০০');
  await expect(page.getByTestId(`bank-acc-bal-${bankPmId}`)).toContainText('০.০০');
  await expect(page.getByTestId('bank-fund-total-liquid')).toContainText('২,০০০.০০');

  // 3. Deposit ৳1,200 (Bangla digits) from Cash -> Bank
  await page.getByTestId('bank-mode-deposit').click();
  await amountInput.fill('১২০০');
  await page.getByTestId('bank-memo-input').fill('জমা স্লিপ #১০১');
  await reviewBtn.click();
  await expect(page.getByTestId('bank-confirm-sheet')).toBeVisible();
  await page.getByTestId('bank-confirm-btn').click();

  await expect(page.getByTestId('bank-move-success')).toBeVisible();
  await expect(page.getByTestId('bank-acc-bal-cash')).toContainText('৮০০.০০');
  await expect(page.getByTestId(`bank-acc-bal-${bankPmId}`)).toContainText('১,২০০.০০');
  await expect(page.getByTestId('bank-fund-total-liquid')).toContainText('২,০০০.০০');

  // 4. Withdraw ৳300 from Bank -> Cash
  await page.getByTestId('bank-mode-withdraw').click();
  await amountInput.fill('300');
  await reviewBtn.click();
  await page.getByTestId('bank-confirm-btn').click();

  await expect(page.getByTestId('bank-move-success')).toBeVisible();
  await expect(page.getByTestId('bank-acc-bal-cash')).toContainText('১,১০০.০০');
  await expect(page.getByTestId(`bank-acc-bal-${bankPmId}`)).toContainText('৯০০.০০');
  await expect(page.getByTestId('bank-fund-total-liquid')).toContainText('২,০০০.০০');

  // 5. Overdraw block: attempt to withdraw ৳5,000 when Bank only has ৳900
  await page.getByTestId('bank-mode-withdraw').click();
  await amountInput.fill('5000');
  await reviewBtn.click();
  await page.getByTestId('bank-confirm-btn').click();

  await expect(page.getByTestId('bank-confirm-sheet')).toContainText(
    'নির্বাচিত মাধ্যমে পর্যাপ্ত জমা নেই',
  );
  // Close confirm sheet and verify balances did not change
  await page.getByRole('button', { name: 'নিশ্চিতকরণ বন্ধ করুন' }).click();
  await expect(page.getByTestId('bank-acc-bal-cash')).toContainText('১,১০০.০০');
  await expect(page.getByTestId(`bank-acc-bal-${bankPmId}`)).toContainText('৯০০.০০');

  // 6. Reverse the latest move (৳300 withdraw) -> restores Cash ৳800, Bank ৳1,200
  const firstItem = page.getByTestId('bank-moves-list').locator('li').first();
  await firstItem.getByRole('button', { name: 'রিভার্স' }).click();
  await page.getByTestId('bank-reverse-reason-input').fill('ভুল উত্তোলন');
  await page.getByTestId('bank-reverse-confirm-btn').click();

  await expect(page.getByTestId('bank-reverse-success')).toBeVisible();
  await expect(firstItem.getByTestId('bank-move-reversed-badge')).toBeVisible();
  await expect(page.getByTestId('bank-acc-bal-cash')).toContainText('৮০০.০০');
  await expect(page.getByTestId(`bank-acc-bal-${bankPmId}`)).toContainText('১,২০০.০০');
  await expect(page.getByTestId('bank-fund-total-liquid')).toContainText('২,০০০.০০');

  expect(await violations(), 'no CSP violations').toEqual([]);
  expect(consoleErrors, 'no console errors').toEqual([]);
});

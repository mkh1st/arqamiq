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
  await page.locator('input[name=name]').fill('ড্যাশবোর্ড অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Dash Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`ড্যাশবোর্ড প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/dash-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  return { slug, tenantId: String(ten!.id), userId: String(usr!.id) };
}

test('dashboard shows live fund balances, month income vs expense after posting entries, pending transfer alert, and passes mobile/desktop checks', async ({ page }) => {
  const violations = await watchViolations(page);
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  const info = await setupAdmin(page);
  const vw = page.viewportSize()!.width;

  // Initial state: zero income/expense, zero fund balances, quick actions >= 44px, no horizontal scroll
  await expect(page.getByTestId('dash-month-income')).toContainText('৳০.০০');
  await expect(page.getByTestId('dash-month-expense')).toContainText('৳০.০০');
  await expect(page.getByTestId('dash-pending-transfers')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  for (const tid of ['tenant-uploads-link', 'dash-new-entry-link', 'to-profile']) {
    const box = (await page.getByTestId(tid).boundingBox())!;
    expect(box.height, `${tid} height >= 44`).toBeGreaterThanOrEqual(44);
  }

  // Navigate to /entry via quick action and post ৳1,200 income on GF
  await page.getByTestId('dash-new-entry-link').click();
  await expect(page).toHaveURL(new RegExp(`/bn/t/${info.slug}/entry$`));

  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('entry-amount-input').fill('1200');
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();

  // Post ৳350 expense on GF (< ৳1,000 voucher threshold)
  await page.getByTestId('entry-another-btn').click();
  await page.getByTestId('entry-type-expense').click();
  await page.getByTestId('head-chip-SALARY').click();
  await page.getByTestId('entry-amount-input').fill('350');
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();

  // Return to dashboard and verify live month summary & fund balance (৳1,200 - ৳350 = ৳850)
  await page.goto(`/bn/t/${info.slug}`);
  await expect(page.getByTestId('dash-month-income')).toContainText('+৳১,২০০.০০');
  await expect(page.getByTestId('dash-month-expense')).toContainText('−৳৩৫০.০০');
  await expect(page.getByTestId('fund-list').locator('li').first()).toContainText('৳৮৫০.০০');

  // Seed a pending_approval interfund transfer and verify alert strip renders
  const funds = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [info.tenantId]);
  const gfId = String(funds.find((f) => f.code === 'GF')!.id);
  const mfId = String(funds.find((f) => f.code === 'MF')!.id);
  const [cashPm] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [info.tenantId]);
  const pmId = String(cashPm!.id);
  const [gfAcc] = await rows("SELECT id FROM ledger_accounts WHERE tenant_id = ? AND fund_id = ? AND type = 'asset_cash'", [info.tenantId, gfId]);
  let [mfAcc] = await rows("SELECT id FROM ledger_accounts WHERE tenant_id = ? AND fund_id = ? AND type = 'asset_cash'", [info.tenantId, mfId]);
  const ts = Date.now();
  if (!mfAcc) {
    const newId = `la-e2e-mf-${rnd(8)}`;
    await run((c) =>
      c.execute({
        sql: 'INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,payment_method_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,0,?)',
        args: [newId, info.tenantId, mfId, 'asset_cash', null, pmId, `${mfId}:asset_cash:${pmId}`, 'MF Cash', ts] as never,
      }),
    );
    mfAcc = { id: newId };
  }
  await run((c) =>
    c.execute({
      sql: 'INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,status,requested_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      args: [
        `ift-e2e-${rnd(8)}`,
        info.tenantId,
        gfId,
        mfId,
        String(gfAcc!.id),
        String(mfAcc!.id),
        10_000,
        'Need funds for miskin distribution',
        'pending_approval',
        info.userId,
        ts,
      ] as never,
    }),
  );

  await page.reload();
  await expect(page.getByTestId('dash-pending-transfers')).toBeVisible();
  await expect(page.getByTestId('dash-pending-transfers')).toContainText('১');
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll with alerts').toBeLessThanOrEqual(vw);

  expect(consoleErrors, 'no console errors').toEqual([]);
  expect(await violations(), 'no CSP violations').toEqual([]);
});

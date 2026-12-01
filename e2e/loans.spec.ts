import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';

/**
 * P8-S02 Loans E2E journey across 360px, 375px, and 1280px:
 * - Borrow loan (with receipt & due date), part repay, lend loan, part collect (with receipt)
 * - Dashboard due-date widget (`dash-loans-due`) + monthIncome/monthExpense staying 0
 * - Loan detail page timeline, receipt links, and reversal restoring balance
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
  await page.route('**/*', (route) =>
    route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }),
  );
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

function todayDhaka(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

for (const viewport of [
  { width: 360, height: 800 },
  { width: 375, height: 812 },
  { width: 1280, height: 800 },
]) {
  test(`P8-S02 borrow, part repay, lend, collect, due-date widget & reversal at ${viewport.width}px`, async ({ page }) => {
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
    await page.locator('input[name=name]').fill('Loans Admin');
    await page.locator('input[name=identifier]').fill(mobile());
    await page.locator('input[name=password]').fill(PW);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/en\/institution\/new$/);

    const tag = rnd(6);
    await page.locator('input[name=name]').fill(`Loans Org ${tag}`);
    await page.locator('input[name=address]').fill('Dhaka');
    await page.getByRole('button', { name: 'Create institution', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/en/t/loans-org-${tag}$`));

    const slug = `loans-org-${tag}`;
    const [tenant] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
    const tenantId = String(tenant!.id);

    // 1. Add a party via Settings -> Modules & Parties
    await page.goto(`/en/t/${slug}/settings/modules`);
    await page.getByTestId('add-party-btn').click();
    await page.getByTestId('party-name-input').fill('Haji Karim');
    await page.getByTestId('party-submit-btn').click();
    await expect(page.getByTestId('parties-list')).toContainText('Haji Karim');

    const [partyRow] = await rows('SELECT id FROM parties WHERE tenant_id = ? AND name = ?', [tenantId, 'Haji Karim']);
    const partyId = String(partyRow!.id);

    // 2. Visit /loans and borrow ৳1,000 due today
    await page.goto(`/en/t/${slug}/loans`);
    await expect(page.getByTestId('loans-page-title')).toBeVisible();
    await assertResponsiveTouchAndClean(page, consoleErrors);

    await page.getByTestId('open-borrow-btn').click();
    await expect(page.getByTestId('bottom-sheet')).toBeVisible();
    await page.getByTestId('loan-principal-input').fill('1000');
    await page.getByTestId('loan-due-input').fill(todayDhaka());
    await page.getByTestId('loan-note-input').fill('Emergency Qard');
    await page.getByTestId('loan-open-submit').click();

    await expect(page.getByTestId('loans-status-banner')).toBeVisible();
    await expect(page.getByTestId('loans-summary-borrowed')).toContainText('৳1,000.00');
    await expect(page.getByTestId(`party-outstanding-${partyId}`)).toContainText('৳1,000.00');

    const [borrowLoan] = await rows(
      "SELECT id FROM loans WHERE tenant_id = ? AND direction = 'borrow' ORDER BY created_at DESC LIMIT 1",
      [tenantId],
    );
    const borrowLoanId = String(borrowLoan!.id);

    // Verify borrow receipt shows partyName
    await page.getByTestId(`loan-open-receipt-${borrowLoanId}`).click();
    await expect(page).toHaveURL(new RegExp(`/en/t/${slug}/receipts/`));
    await expect(page.getByTestId('receipt-party')).toContainText('Haji Karim');

    // 3. Return to /loans and make a partial repayment of ৳400
    await page.goto(`/en/t/${slug}/loans`);
    await page.getByTestId(`loan-settle-btn-${borrowLoanId}`).click();
    await expect(page.getByTestId('bottom-sheet')).toBeVisible();
    await page.getByTestId('settle-amount-input').fill('400');
    await page.getByTestId('loan-settle-submit').click();

    await expect(page.getByTestId(`loan-remaining-${borrowLoanId}`)).toContainText('৳600.00');
    await expect(page.getByTestId(`loan-status-${borrowLoanId}`)).toContainText('Open');

    // 4. Lend ৳500 to Haji Karim and collect ৳200
    await page.getByTestId('open-lend-btn').click();
    await expect(page.getByTestId('bottom-sheet')).toBeVisible();
    await page.getByTestId('loan-principal-input').fill('500');
    await page.getByTestId('loan-open-submit').click();
    await expect(page.getByTestId('loans-summary-lent')).toContainText('৳500.00');

    await page.getByTestId('tab-lend').click();
    const [lendLoan] = await rows(
      "SELECT id FROM loans WHERE tenant_id = ? AND direction = 'lend' ORDER BY created_at DESC LIMIT 1",
      [tenantId],
    );
    const lendLoanId = String(lendLoan!.id);

    await page.getByTestId(`loan-settle-btn-${lendLoanId}`).click();
    await page.getByTestId('settle-amount-input').fill('200');
    await page.getByTestId('loan-settle-submit').click();
    await expect(page.getByTestId(`loan-remaining-${lendLoanId}`)).toContainText('৳300.00');

    // 5. Dashboard shows due-date widget and leaves income/expense at ৳0.00
    await page.goto(`/en/t/${slug}`);
    await expect(page.getByTestId('dash-loans-due')).toBeVisible();
    await expect(page.getByTestId(`dash-due-loan-${borrowLoanId}`)).toContainText('Haji Karim');
    await expect(page.getByTestId('dash-month-income')).toContainText('৳0.00');
    await expect(page.getByTestId('dash-month-expense')).toContainText('৳0.00');

    // 6. Loan detail page: timeline + reverse repayment restores ৳1,000.00
    await page.goto(`/en/t/${slug}/loans/${borrowLoanId}`);
    await expect(page.getByTestId('loan-detail-card')).toBeVisible();
    await assertResponsiveTouchAndClean(page, consoleErrors);

    const [repayRow] = await rows(
      "SELECT entry_id FROM loan_payments WHERE tenant_id = ? AND loan_id = ? AND amount > 0 LIMIT 1",
      [tenantId, borrowLoanId],
    );
    const repayEntryId = String(repayRow!.entry_id);

    await page.getByTestId(`loan-payment-reverse-${repayEntryId}`).click();
    await page.getByTestId('loan-reverse-reason').fill('Entered wrong amount');
    await page.getByTestId('loan-reverse-submit').click();

    await expect(page.getByTestId('loan-detail-remaining')).toContainText('৳1,000.00');
    await expect(page.getByTestId(`payment-reversed-${repayEntryId}`)).toBeVisible();

    // The reversed repayment moves liquid funds and leaves turnover and net worth at zero.
    const [reversalRow] = await rows(
      'SELECT id FROM journal_entries WHERE tenant_id = ? AND reverses_entry_id = ?',
      [tenantId, repayEntryId],
    );
    await page.goto(`/en/t/${slug}/reports`);
    await page.getByTestId('report-tab-cashbook').click();
    await expect(page.getByTestId('report-panel-cashbook')).toBeVisible();
    await page.getByTestId('hide-reversed-toggle').uncheck();
    const cashbookRowPrefix = viewport.width >= 1024 ? 'cashbook-table-row' : 'cashbook-row';
    await expect(page.getByTestId(`${cashbookRowPrefix}-${String(reversalRow!.id)}`)).toContainText('Non-income/expense');
    await expect(page.getByTestId('cashbook-total-income')).toContainText('৳0.00');
    await expect(page.getByTestId('cashbook-total-expense')).toContainText('৳0.00');
    await expect(page.getByTestId('cashbook-liquid-in')).toContainText('৳1,600.00');
    await expect(page.getByTestId('cashbook-liquid-out')).toContainText('৳900.00');

    await page.getByTestId('report-tab-pnl').click();
    await expect(page.getByTestId('pnl-net-surplus')).toContainText('৳0.00');

    await page.getByTestId('report-tab-position').click();
    await expect(page.getByTestId('position-liquid-total')).toContainText('৳700.00');
    await expect(page.getByTestId('position-receivable')).toContainText('৳300.00');
    await expect(page.getByTestId('position-payable')).toContainText('৳1,000.00');
    await expect(page.getByTestId('position-net-worth')).toContainText('৳0.00');
  });
}

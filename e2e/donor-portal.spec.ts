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

function dhakaToday(): string {
  const parts: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())) {
    parts[p.type] = p.value;
  }
  return `${parts.year}-${parts.month}-${parts.day}`;
}

test.beforeEach(async ({ page }) => {
  const ip = `192.0.2.${1 + Math.floor(Math.random() * 250)}`;
  await page.route('**/*', (route) =>
    route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip + '' } }),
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

async function setupOrgDonorAndPledge(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('পোর্টাল অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Donor Portal Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`দাতা পোর্টাল মাদ্রাসা ${tag}`);
  await page.locator('input[name=address]').fill('মিরপুর, ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/donor-portal-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const tenantId = String(ten!.id);

  // Create donor D-0001 with PIN via UI
  const vw = page.viewportSize()!.width;
  if (vw >= 1024) {
    await page.getByTestId('side-donors').click();
  } else {
    await page.getByTestId('nav-more').click();
    await page.getByTestId('more-donors').click();
  }
  await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/donors$`));
  await page.getByTestId('add-donor-btn').click();
  await page.getByTestId('donor-form-name').fill('Haji Abdul Karim');
  await page.getByTestId('donor-form-nameBn').fill('হাজী আব্দুল করিম');
  await page.getByTestId('donor-form-submit').click();

  await expect(page.getByTestId('donor-pin-sheet')).toBeVisible();
  const donorCode = (await page.getByTestId('donor-pin-code').innerText()).trim();
  const donorPin = (await page.getByTestId('donor-pin-value').innerText()).trim();
  expect(donorPin).toMatch(/^\d{6}$/);
  await page.getByTestId('donor-pin-done-btn').click();

  // Create pledge & record partial payment so donor sees matrix + donation + receipt
  await page.goto(`/bn/t/${slug}/pledges`);
  const curYm = dhakaToday().slice(0, 7);
  await page.getByTestId('add-pledge-btn').click();
  const donorPicker = page.getByTestId('pledge-create-donor');
  await donorPicker.fill(donorCode);
  await expect(page.getByRole('option', { name: new RegExp(donorCode) })).toBeVisible();
  await donorPicker.press('Enter');
  await page.getByTestId('pledge-create-amount').fill('500');
  await page.getByTestId('pledge-create-start').fill(curYm);
  await page.getByTestId('pledge-create-submit').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);

  const [pledgeRow] = await rows(
    'SELECT id FROM pledges WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1',
    [tenantId],
  );
  const pledgeId = String(pledgeRow!.id);

  await page.getByTestId(`pledge-pay-${pledgeId}`).click();
  await page.getByTestId('pledge-pay-amount').fill('200');
  await page.getByTestId('pledge-pay-submit').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);
  await expect(page.getByTestId('pledge-payment-result')).toBeVisible();

  const [receiptRow] = await rows(
    'SELECT receipt_no FROM receipts WHERE tenant_id = ? ORDER BY issued_at DESC LIMIT 1',
    [tenantId],
  );
  const receiptNo = String(receiptRow!.receipt_no);

  return { slug, tenantId, donorCode, donorPin, pledgeId, curYm, receiptNo };
}

test('donor portal login, invalid PIN error, pledge matrix, donation history, receipt link, and sign-out', async ({
  page,
}) => {
  const violations = await watchViolations(page);
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  const vw = page.viewportSize()!.width;
  const { slug, tenantId, donorCode, donorPin, pledgeId, curYm, receiptNo } = await setupOrgDonorAndPledge(page);

  // Even while staff cookie is present, visiting /bn/d must redirect to /bn/d/login (strict cookie separation)
  await page.goto(`/bn/d`);
  await expect(page).toHaveURL(/\/bn\/d\/login$/);

  // Visit login page prefilled with ?org=
  await page.goto(`/bn/d/login?org=${slug}`);
  await expect(page.getByTestId('donor-login-title')).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
    'no horizontal scroll on donor login',
  ).toBeLessThanOrEqual(vw);

  // Check touch target heights >= 44px and input font-size >= 16px
  for (const tid of ['donor-login-slug', 'donor-login-code', 'donor-login-pin', 'donor-login-submit']) {
    const b = (await page.getByTestId(tid).boundingBox())!;
    expect(b.height, `${tid} height >= 44px`).toBeGreaterThanOrEqual(44);
  }
  const pinFont = await page
    .getByTestId('donor-login-pin')
    .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(pinFont).toBeGreaterThanOrEqual(16);

  // 1. Invalid PIN error
  const wrongPin = donorPin === '000000' ? '111111' : '000000';
  await page.getByTestId('donor-login-code').fill(donorCode);
  await page.getByTestId('donor-login-pin').fill(wrongPin);
  await page.getByTestId('donor-login-submit').click();
  await expect(page.getByTestId('donor-login-alert')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/bn/d/login`));

  // 2. Valid Donor ID + PIN sign-in -> lands on /bn/d
  await page.getByTestId('donor-login-pin').fill(donorPin);
  await page.getByTestId('donor-login-submit').click();
  await expect(page).toHaveURL(/\/bn\/d$/);

  await expect(page.getByTestId('donor-portal-name')).toContainText('হাজী আব্দুল করিম');
  await expect(page.getByTestId('donor-portal-code-badge')).toContainText(donorCode);
  await expect(page.getByTestId('donor-summary-total')).toContainText('২০০');

  // Pledge matrix (12 cells, curYm = partial)
  await expect(page.getByTestId(`donor-pledge-matrix-${pledgeId}`)).toBeVisible();
  const matrixCells = page.locator(`[data-testid^="matrix-cell-"]`);
  await expect(matrixCells).toHaveCount(12);
  await expect(page.getByTestId(`matrix-cell-${curYm}`)).toHaveAttribute('data-status', 'partial');

  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
    'no horizontal scroll on donor portal',
  ).toBeLessThanOrEqual(vw);

  // 3. Donation history + open receipt link
  await expect(page.getByTestId('donor-history-section')).toContainText(receiptNo);
  await page.getByTestId(`donor-receipt-link-${receiptNo}`).click();
  await expect(page).toHaveURL(/\/bn\/receipt\//);
  await expect(page.getByTestId('receipt-no')).toContainText(receiptNo);
  await expect(page.locator('main')).toContainText(donorCode);

  // Publish a manual bKash account, report a transfer, and post only after statement review.
  await page.goto(`/bn/t/${slug}/settings`);
  await page.getByTestId('settings-tab-paymentMethods').click();
  await page.getByTestId('add-pm-btn').click();
  await page.locator('select[name=type]').selectOption('bkash');
  await page.locator('input[name=label]').fill('Manual bKash');
  await page.locator('input[name=accountNumber]').fill('01711000999');
  await page.locator('input[name=donorTransferEnabled]').check();
  await page.getByTestId('pm-save-btn').click();
  await expect(page.getByTestId('pm-list')).toContainText('Manual bKash');

  await page.goto('/bn/d');
  const transfer = page.getByTestId('donor-transfer');
  await transfer.locator('select[name=paymentMethodId]').selectOption({ label: 'Manual bKash' });
  await expect(transfer.getByTestId('donor-transfer-account')).toHaveText('01711000999');
  await transfer.locator('input[name=amount]').fill('125');
  await transfer.locator('input[name=reference]').fill(`TRX-${slug}`);
  await transfer.getByRole('button', { name: 'যাচাইয়ের জন্য পাঠান' }).click();
  await expect(transfer).toContainText('যাচাইয়ের অপেক্ষায়');
  const [report] = await rows('SELECT id FROM donor_payment_reports WHERE tenant_id = ?', [tenantId]);
  const key = 'pi:' + report!.id;
  expect(await rows('SELECT id FROM journal_entries WHERE tenant_id = ? AND idempotency_key = ?', [tenantId, key])).toHaveLength(0);

  const [fund] = await rows("SELECT id FROM funds WHERE tenant_id = ? AND code = 'GF'", [tenantId]);
  const [head] = await rows("SELECT id FROM heads WHERE tenant_id = ? AND code = 'DONATION'", [tenantId]);
  await page.goto(`/bn/t/${slug}/payments`);
  const review = page.getByTestId('donor-transfer-review');
  await review.getByRole('combobox', { name: 'তহবিল', exact: true }).selectOption(String(fund!.id));
  await review.getByRole('combobox', { name: 'আয়ের খাত', exact: true }).selectOption(String(head!.id));
  await review.getByRole('checkbox').check();
  await review.getByRole('button', { name: 'গ্রহণ করে হিসাবভুক্ত করুন' }).click();
  await expect(review).toHaveCount(0);
  expect(await rows('SELECT id FROM journal_entries WHERE tenant_id = ? AND idempotency_key = ?', [tenantId, key])).toHaveLength(1);

  await page.goto('/bn/d');
  await expect(transfer).toContainText('গৃহীত');
  await page.getByTestId('donor-signout-btn').click();
  await expect(page).toHaveURL(/\/bn\/d\/login$/);

  // Confirm session invalidated
  await page.goto('/bn/d');
  await expect(page).toHaveURL(/\/bn\/d\/login$/);

  expect(consoleErrors, 'zero console errors').toEqual([]);
  expect(await violations(), 'zero CSP violations').toEqual([]);
});

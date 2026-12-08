import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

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

function addMonths(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const idx = y! * 12 + (m! - 1) + delta;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}`;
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

async function setupAdminWithDonor(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('প্রতিশ্রুতি অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Pledge Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`প্রতিশ্রুতি মাদ্রাসা ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/pledge-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);

  // Create a donor via UI first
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
  const donorMobile = mobile();
  await page.getByTestId('donor-form-mobile').fill(donorMobile);
  await page.getByTestId('donor-form-submit').click();
  await expect(page.getByTestId('donor-pin-sheet')).toBeVisible();
  await page.getByTestId('donor-pin-done-btn').click();

  return { slug, tenantId: String(ten!.id), userId: String(usr!.id), donorMobile };
}

test('pledge creation, 12-cell matrix, partial + advance payment + receipt link, amount update, reversal & pause', async ({
  page,
}) => {
  const violations = await watchViolations(page);
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  const { slug, tenantId, userId, donorMobile } = await setupAdminWithDonor(page);
  const vw = page.viewportSize()!.width;
  const isDesktop = vw >= 1024;
  const curYm = dhakaToday().slice(0, 7);
  const nextYm = addMonths(curYm, 1);
  const curYear = Number(curYm.slice(0, 4));
  const nextYear = Number(nextYm.slice(0, 4));

  // Navigate to Pledges via responsive nav (desktop sidebar vs mobile More sheet)
  if (isDesktop) {
    await page.getByTestId('side-pledges').click();
  } else {
    await page.getByTestId('nav-more').click();
    await expect(page.getByTestId('more-pledges')).toBeVisible();
    await page.getByTestId('more-pledges').click();
  }
  await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/pledges$`));
  await expect(page.getByTestId('pledges-page-title')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  // Touch target >= 44px and input font-size >= 16px
  for (const tid of ['pledge-search-input', 'add-pledge-btn']) {
    const b = (await page.getByTestId(tid).boundingBox())!;
    expect(b.height, `${tid} height >= 44px`).toBeGreaterThanOrEqual(44);
  }
  const searchFont = await page.getByTestId('pledge-search-input').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(searchFont).toBeGreaterThanOrEqual(16);

  // 1. Create a monthly pledge starting curYm with amount 500
  await page.getByTestId('add-pledge-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  const donorPicker = page.getByTestId('pledge-create-donor');
  await donorPicker.fill('D-0002');
  await expect(page.getByRole('option', { name: /D-0002/ })).toBeVisible();
  await donorPicker.fill(donorMobile);
  await expect(page.getByRole('option', { name: /হাজী আব্দুল করিম/ })).toBeVisible();
  await donorPicker.press('Enter');
  await expect(donorPicker).toHaveValue(/হাজী আব্দুল করিম.*D-0002/);
  await expect(donorPicker).toHaveAttribute('aria-expanded', 'false');
  await page.getByTestId('pledge-create-amount').fill('500');
  await page.getByTestId('pledge-create-start').fill(curYm);
  await page.getByTestId('pledge-create-submit').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);

  const [pledgeRow] = await rows('SELECT id FROM pledges WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1', [tenantId]);
  const pledgeId = String(pledgeRow!.id);

  // Verify 12-cell matrix renders and curYm is unpaid
  await expect(page.getByTestId(`pledge-matrix-${pledgeId}`)).toBeHidden();
  await page.getByTestId(`pledge-card-${pledgeId}`).locator('summary').click();
  await expect(page.getByTestId(`pledge-matrix-${pledgeId}`)).toBeVisible();
  const matrixCells = page.locator(`[data-testid^="pledge-cell-${pledgeId}-"]`);
  await expect(matrixCells).toHaveCount(12);
  await expect(page.getByTestId(`pledge-cell-${pledgeId}-${curYm}`)).toHaveAttribute('data-status', 'unpaid');
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll with matrix').toBeLessThanOrEqual(vw);

  // Simulate an elapsed period that the read-only workspace cannot materialize.
  const previousMonth = addMonths(curYm, -1);
  await rows('UPDATE tenants SET status = ? WHERE id = ?', ['suspended', tenantId]);
  await rows('UPDATE pledges SET start_period = ? WHERE id = ? AND tenant_id = ?', [previousMonth, pledgeId, tenantId]);
  try {
    await page.reload();
    await expect(page.getByTestId(`pledge-arrears-${pledgeId}`)).toContainText('৳১,০০০');
    await page.getByTestId('pledge-overdue-filter').click();
    await expect(page.getByTestId(`pledge-card-${pledgeId}`)).toBeVisible();
    expect(await rows('SELECT period FROM pledge_periods WHERE pledge_id = ? AND period = ?', [pledgeId, previousMonth])).toEqual([]);
  } finally {
    await rows('UPDATE pledges SET start_period = ? WHERE id = ? AND tenant_id = ?', [curYm, pledgeId, tenantId]);
    await rows('UPDATE tenants SET status = ? WHERE id = ?', ['active', tenantId]);
  }
  await page.reload();

  // 2. Without an assigned book, slip input is disabled; after assigning books 01 & 05, valid page 120 posts
  await page.getByTestId(`pledge-pay-${pledgeId}`).click();
  await expect(page.getByTestId('pledge-pay-slip-number')).toBeDisabled();
  await expect(page.getByTestId('pledge-slip-book-hint')).toContainText('কোনো সক্রিয় রসিদ বই বরাদ্দ নেই');
  await page.getByTestId('bottom-sheet-close').click();

  const [adminMem] = await rows('SELECT id FROM memberships WHERE tenant_id = ? AND user_id = ?', [tenantId, userId]);
  const rbTs = Date.now();
  await run(async (c) => {
    await c.execute({
      sql: `INSERT INTO receipt_books (id,tenant_id,book_no,page_from,page_to,created_by,status,created_at,updated_at) VALUES
            (?,?,?,?,?,?,'assigned',?,?),
            (?,?,?,?,?,?,'assigned',?,?)`,
      args: [
        `rb01-${tenantId}`, tenantId, '01', 101, 150, userId, rbTs, rbTs,
        `rb05-${tenantId}`, tenantId, '05', 555, 600, userId, rbTs, rbTs,
      ] as never,
    });
    await c.execute({
      sql: `INSERT INTO receipt_book_assignments (id,tenant_id,book_id,membership_id,page_from,page_to,status,assigned_by,assigned_at) VALUES
            (?,?,?,?,?,?,'active',?,?),
            (?,?,?,?,?,?,'active',?,?)`,
      args: [
        `rba01-${tenantId}`, tenantId, `rb01-${tenantId}`, adminMem!.id, 101, 150, userId, rbTs,
        `rba05-${tenantId}`, tenantId, `rb05-${tenantId}`, adminMem!.id, 555, 600, userId, rbTs,
      ] as never,
    });
  });
  await page.reload();
  if (!(await page.getByTestId(`pledge-matrix-${pledgeId}`).isVisible())) {
    await page.getByTestId(`pledge-card-${pledgeId}`).locator('summary').click();
  }

  // Partial payment of 200 -> out-of-range 151 disables save; valid 120 matches Book 01 & receipt link works
  await page.getByTestId(`pledge-pay-${pledgeId}`).click();
  await page.getByTestId('pledge-pay-amount').fill('200');
  await page.getByTestId('pledge-pay-slip-number').fill('151');
  await expect(page.getByTestId('pledge-slip-book-error')).toBeVisible();
  await expect(page.getByTestId('pledge-pay-submit')).toBeDisabled();
  await page.getByTestId('pledge-pay-slip-number').fill('120');
  await expect(page.getByTestId('pledge-slip-book-hint')).toContainText('বই ০১');
  await expect(page.getByTestId('pledge-pay-submit')).toBeEnabled();
  const fixture = join('node_modules', '.cache', 'arqamiq-e2e-r2');
  await mkdir(fixture, { recursive: true });
  await page.route('https://e2e-only-account.r2.cloudflarestorage.com/**', async (route) => {
    const request = route.request();
    await writeFile(join(fixture, new URL(request.url()).pathname.split('/').at(-1)!), request.postDataBuffer()!);
    await route.fulfill({ status: 200 });
  });
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 80;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 160, 80);
    ctx.fillStyle = '#134e35';
    ctx.fillText('PLEDGE-42', 14, 28);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  await page.getByTestId('upload-file-input').setInputFiles({
    name: 'receipt.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64'),
  });
  await expect(page.getByTestId('upload-preview-list')).toBeVisible();
  await page.getByTestId('pledge-pay-submit').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);

  await expect(page.getByTestId('pledge-payment-result')).toBeVisible();
  await expect(page.getByTestId(`pledge-cell-${pledgeId}-${curYm}`)).toHaveAttribute('data-status', 'partial');

  // Follow receipt link and return
  await page.getByTestId('pledge-payment-receipt-link').click();
  await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/receipts/`));
  await expect(page.getByTestId('receipt-card')).toBeVisible();
  await expect(page.getByTestId('receipt-title')).toContainText('বই ০১ · পৃষ্ঠা ১২০');
  await expect.poll(() => page.getByTestId('receipt-attachment').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByTestId('receipt-attachment')).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('receipt-pdf-btn').click()]);
  const pdf = await readFile((await download.path())!);
  expect(pdf.includes(Buffer.from('/Subtype /Image'))).toBe(true);
  await expect(page.getByTestId('receipt-pledge-periods')).toContainText(curYm);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/pledges`));
  const periodSummary = page.getByTestId(`pledge-card-${pledgeId}`).locator('summary');
  if (!(await page.getByTestId(`pledge-matrix-${pledgeId}`).isVisible())) await periodSummary.click();

  // 3. Advance payment of 800 -> already-used 120 disables save; clearing slip (optional) allows saving
  await page.getByTestId(`pledge-pay-${pledgeId}`).click();
  await page.getByTestId('pledge-pay-amount').fill('800');
  await page.getByTestId('pledge-pay-slip-number').fill('120');
  await expect(page.getByTestId('pledge-slip-book-error')).toBeVisible();
  await expect(page.getByTestId('pledge-pay-submit')).toBeDisabled();
  await page.getByTestId('pledge-pay-slip-number').fill('');
  await expect(page.getByTestId('pledge-slip-book-error')).toHaveCount(0);
  await expect(page.getByTestId('pledge-pay-submit')).toBeEnabled();
  await page.getByTestId('pledge-pay-submit').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);

  await expect(page.getByTestId(`pledge-cell-${pledgeId}-${curYm}`)).toHaveAttribute('data-status', 'paid');
  await page.getByTestId('pledge-overdue-filter').click();
  await expect(page.getByTestId(`pledge-card-${pledgeId}`)).toHaveCount(0);
  await page.getByTestId('pledge-overdue-filter').click();
  if (nextYear === curYear) {
    await expect(page.getByTestId(`pledge-cell-${pledgeId}-${nextYm}`)).toHaveAttribute('data-status', 'paid');
  } else {
    await page.getByTestId('pledge-next-year').click();
    await expect(page.getByTestId(`pledge-cell-${pledgeId}-${nextYm}`)).toHaveAttribute('data-status', 'paid');
    await page.getByTestId('pledge-prev-year').click();
  }

  // 4. Update pledge amount to 750 (snapshot immunity: curYm/nextYm remain paid with old dueAmount)
  await page.getByTestId(`pledge-edit-amount-${pledgeId}`).click();
  await page.getByTestId('pledge-update-amount-input').fill('750');
  await page.getByTestId('pledge-update-amount-submit').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);
  await expect(page.getByTestId(`pledge-amount-${pledgeId}`)).toContainText('৭৫০');

  // 5. Reverse the 800 advance payment -> curYm restores to partial!
  const [advEntry] = await rows(
    'SELECT id FROM journal_entries WHERE tenant_id = ? AND amount = 80000 ORDER BY created_at DESC LIMIT 1',
    [tenantId],
  );
  await page.getByTestId(`pledge-reverse-pmt-${String(advEntry!.id)}`).click();
  await page.getByTestId('pledge-reverse-reason-input').fill('ভুল এন্ট্রি সংশোধন');
  await page.getByTestId('pledge-reverse-confirm-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);
  await expect(page.getByTestId(`pledge-cell-${pledgeId}-${curYm}`)).toHaveAttribute('data-status', 'partial');

  // 6. Pause pledge -> status becomes paused, curYm (partial) stays partial
  await page.getByTestId(`pledge-pause-${pledgeId}`).click();
  await page.getByTestId('pledge-status-confirm-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);
  await expect(page.getByTestId(`pledge-cell-${pledgeId}-${curYm}`)).toHaveAttribute('data-status', 'partial');
  await expect(page.getByTestId(`pledge-resume-${pledgeId}`)).toBeVisible();

  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll at end').toBeLessThanOrEqual(vw);
  expect(await violations(), 'CSP violations').toEqual([]);
  expect(consoleErrors, 'console errors').toEqual([]);
});

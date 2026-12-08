import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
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

test.beforeEach(async ({ page }) => {
  const ip = `192.0.2.${1 + Math.floor(Math.random() * 250)}`;
  await page.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip + '' } }));
});

async function signUpAndCreateInstitution(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('এন্ট্রি অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Entry Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`এন্ট্রি প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/entry-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  return { slug, tenantId: String(ten!.id), userId: String(usr!.id), mobile: m };
}

async function watchViolations(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

test('entry fund, mode and photo controls fit in Bangla and English', async ({ page }) => {
  const { slug } = await signUpAndCreateInstitution(page);
  for (const locale of ['bn', 'en']) {
    await page.goto(`/${locale}/t/${slug}/entry`);
    const funds = page.getByTestId('fund-pills');
    const radios = funds.getByRole('radio');
    await expect(radios).toHaveCount(3);
    expect(await funds.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(await funds.evaluate((el) => el.clientWidth));
    const firstFundBox = (await radios.nth(0).boundingBox())!;
    for (let idx = 0; idx < 3; idx++) {
      const box = (await radios.nth(idx).boundingBox())!;
      expect(Math.abs(box.y - firstFundBox.y), `fund pill ${idx} on single row (${locale})`).toBeLessThanOrEqual(2);
      expect(box.height, `fund pill ${idx} height >= 44 (${locale})`).toBeGreaterThanOrEqual(44);
    }
    const restricted = funds.getByTestId('fund-pill-MF');
    await expect(restricted.locator('svg.lucide-lock')).toBeVisible();
    await expect(restricted).toHaveAccessibleName(locale === 'en' ? /Restricted/ : /সংরক্ষিত/);
    await expect(restricted).not.toContainText(locale === 'en' ? 'Restricted' : 'সংরক্ষিত');
    for (const mode of ['money', 'goods']) {
      const button = page.getByTestId(`mode-toggle-${mode}`);
      const label = button.locator('span');
      expect(await label.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      })).toBe(1);
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await page.getByTestId('entry-type-expense').click();
    const choose = page.getByTestId('upload-pick-btn');
    const camera = page.getByTestId('upload-camera-btn');
    const [chooseBox, cameraBox] = await Promise.all([choose.boundingBox(), camera.boundingBox()]);
    expect(chooseBox!.y).toBe(cameraBox!.y);
    expect(chooseBox!.width).toBeCloseTo(cameraBox!.width, 0);
    expect(cameraBox!.x - chooseBox!.x - chooseBox!.width).toBeGreaterThanOrEqual(8);
    for (const button of [choose, camera]) {
      const box = (await button.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(await button.locator('span').evaluate((label) => {
        const range = document.createRange();
        range.selectNodeContents(label);
        return range.getClientRects().length;
      })).toBe(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    await choose.focus();
    await page.keyboard.press('Tab');
    await expect(camera).toBeFocused();
    await expect(camera).toHaveCSS('outline-style', 'solid');
  }
});

test('<= 5 taps income donation, Another entry preserves fund/head, Bangla decimal keypad & double-tap idempotency', async ({ page }) => {
  const violations = await watchViolations(page);
  const { slug, tenantId } = await signUpAndCreateInstitution(page);
  await page.goto(`/bn/t/${slug}/entry`);

  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  // Accessibility & zoom guard: input >= 16px, review button >= 44px
  const amountInput = page.getByTestId('entry-amount-input');
  await expect(amountInput).toBeVisible();
  const amountFont = await amountInput.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(amountFont).toBeGreaterThanOrEqual(16);
  const reviewBtn = page.getByTestId('entry-review-btn');
  await expect(reviewBtn).toBeVisible();
  const reviewBox = (await reviewBtn.boundingBox())!;
  expect(reviewBox.height).toBeGreaterThanOrEqual(44);

  // Lazy-load bundle guard: heavy upload/pdf libs not loaded on /entry mount
  const loadedUrls = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name));
  expect(loadedUrls.some((u) => /pdfjs|browser-image-compression/i.test(u))).toBe(false);

  // Repeat donation in <= 5 taps (GF + Cash + Income preselected):
  // Tap 1: Head (DONATION) -> Tap 2: Subtype (ZAKAT) -> Tap 3: Quick amount 500 -> Tap 4: Review -> Tap 5: Confirm
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('subtype-chip-ZAKAT').click();
  await page.getByTestId('quick-amount-500').click();
  await page.getByTestId('entry-review-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  await page.getByTestId('entry-confirm-btn').click();

  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  await expect(page.getByTestId('entry-receipt-no')).toContainText('-000001');
  await expect(page.getByTestId('entry-amount-words')).toContainText('পাঁচশত টাকা মাত্র');

  // Click "আরেকটি এন্ট্রি" -> MUST preserve Fund (GF) + Head (DONATION) + Subtype (ZAKAT)
  await page.getByTestId('entry-another-btn').click();
  await expect(page.getByTestId('entry-amount-input')).toHaveValue('');
  await expect(page.getByTestId('fund-pill-GF')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('head-chip-DONATION')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('subtype-chip-ZAKAT')).toHaveAttribute('aria-checked', 'true');

  // Enter Bangla decimal amount + double-tap confirm -> posts only 1 second entry!
  await page.getByTestId('entry-amount-input').fill('১২৫০.৫০');
  await page.getByTestId('entry-review-btn').click();
  const confirmBtn = page.getByTestId('entry-confirm-btn');
  await confirmBtn.dblclick().catch(() => undefined); // button disables after 1st click or replays same idempotencyKey

  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  await expect(page.getByTestId('entry-receipt-no')).toContainText('-000002');
  await expect(page.getByTestId('money-value').first()).toContainText('৳১,২৫০.৫০');

  const entries = await rows("SELECT amount, status FROM journal_entries WHERE tenant_id = ? ORDER BY created_at ASC", [tenantId]);
  expect(entries).toHaveLength(2);
  expect(entries.map((e) => Number(e.amount))).toEqual([50_000, 125_050]);

  expect(await violations()).toEqual([]);
});

test('expense requires a verified voucher and blocks overdraft (I6)', async ({ page }) => {
  const violations = await watchViolations(page);
  const { slug, tenantId } = await signUpAndCreateInstitution(page);
  await page.goto(`/bn/t/${slug}/entry`);

  // Fund a voucher-required expense while leaving an overdraft case to test.
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('entry-amount-input').fill('1500');
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  await page.getByTestId('entry-another-btn').click();

  // Switch to Expense
  await page.getByTestId('entry-type-expense').click();
  await expect(page.getByTestId('entry-voucher-box')).toBeVisible();

  await page.getByTestId('entry-amount-input').fill('2000');
  await page.getByTestId('entry-review-btn').click();
  await expect(page.getByTestId('error-state')).toContainText('ভাউচার');
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);

  // Generate small voucher PNG in Chrome, compress via Web Worker, upload to mocked R2
  const pngB64 = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 400;
    c.height = 300;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(0, 0, 400, 300);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(40, 40, 200, 30);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
    const u8 = new Uint8Array(await blob.arrayBuffer());
    return btoa(String.fromCharCode(...u8));
  });
  let object: { file: string; bytes: Buffer } | undefined;
  let releaseFirstUpload!: () => void;
  const holdFirstUpload = new Promise<void>((resolve) => { releaseFirstUpload = resolve; });
  const firstUploadStarted = page.waitForRequest('https://e2e-only-account.r2.cloudflarestorage.com/**');
  await page.route('https://e2e-only-account.r2.cloudflarestorage.com/**', async (route) => {
    const request = route.request();
    const name = new URL(request.url()).pathname.split('/').at(-1) ?? '';
    expect(request.method()).toBe('PUT');
    expect(request.headers()['if-none-match']).toBe('*');
    expect(name).toMatch(/^[A-Z0-9]+-[a-f0-9]{64}\.webp$/);
    const firstUpload = object === undefined;
    object = {
      file: join('node_modules', '.cache', 'arqamiq-e2e-r2', name),
      bytes: request.postDataBuffer()!,
    };
    if (firstUpload) await holdFirstUpload;
    await route.fulfill({ status: 200, body: '' });
  });
  const voucherFile = {
    name: 'voucher.png',
    mimeType: 'image/png',
    buffer: Buffer.from(pngB64, 'base64'),
  };
  const chooseFile = page.waitForEvent('filechooser');
  await page.getByTestId('upload-pick-btn').click();
  await (await chooseFile).setFiles(voucherFile);
  await firstUploadStarted;
  const firstUploadFinished = page.waitForEvent('requestfinished', {
    predicate: (request) => request.url().startsWith('https://e2e-only-account.r2.cloudflarestorage.com/'),
  });
  try {
    await page.getByTestId('entry-type-income').click();
    await expect(page.getByTestId('upload-file-input')).toHaveCount(1);
  } finally {
    releaseFirstUpload();
  }
  await firstUploadFinished;
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('entry-amount-input').fill('100');
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  expect(await rows('SELECT id FROM attachments WHERE tenant_id = ?', [tenantId])).toEqual([]);

  await page.getByTestId('entry-another-btn').click();
  await page.getByTestId('entry-type-expense').click();
  await page.getByTestId('entry-amount-input').fill('4000');
  const capturePhoto = page.waitForEvent('filechooser');
  await page.getByTestId('upload-camera-btn').click();
  const cameraChooser = await capturePhoto;
  expect(await cameraChooser.element().getAttribute('capture')).toBe('environment');
  await cameraChooser.setFiles(voucherFile);
  await expect(page.getByTestId('upload-preview-list').locator('li')).toHaveCount(1);

  const uploaded = object!;
  try {
    // A successful PUT response alone does not establish that the object exists.
    await page.getByTestId('entry-review-btn').click();
    await page.getByTestId('entry-confirm-btn').click();
    await expect(page.getByTestId('bottom-sheet').getByTestId('error-state')).toContainText('সংযুক্ত ফাইল');
    expect(await rows("SELECT id FROM journal_entries WHERE tenant_id = ? AND type = 'expense'", [tenantId])).toEqual([]);

    await mkdir(join('node_modules', '.cache', 'arqamiq-e2e-r2'), { recursive: true });
    await writeFile(uploaded.file, uploaded.bytes);
    await page.getByTestId('entry-confirm-btn').click();
    await expect(page.getByTestId('bottom-sheet').getByTestId('error-state')).toContainText('পর্যাপ্ত জমা নেই');

    await page.getByTestId('bottom-sheet-close').click();
    await page.getByTestId('entry-amount-input').fill('1200');
    await page.getByTestId('entry-review-btn').click();
    await page.getByTestId('entry-confirm-btn').click();
    await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  } finally {
    await rm(uploaded.file, { force: true });
  }

  const atts = await rows('SELECT entity_type, mime FROM attachments WHERE tenant_id = ?', [tenantId]);
  expect(atts).toEqual([{ entity_type: 'journal_entry', mime: 'image/webp' }]);
  expect(await violations()).toEqual([]);
});

test('collector sees ONLY assigned income heads, no expense tab, and date locked to today', async ({ page }) => {
  const { slug, tenantId } = await signUpAndCreateInstitution(page);

  // Sign out admin and sign up a second user, attach as collector scoped strictly to OFFICE_INCOME
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-signout').click();
  await expect(page).toHaveURL(/\/bn\/login$/);

  const collMobile = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('আদায়কারী');
  await page.locator('input[name=identifier]').fill(collMobile);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const [collUser] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(collMobile)]);
  const [officeHead] = await rows("SELECT id FROM heads WHERE tenant_id = ? AND code = 'OFFICE_INCOME'", [tenantId]);
  const ts = Date.now();
  const memId = `m-col-${rnd(6)}`;
  await run(async (c) => {
    await c.execute({
      sql: 'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      args: [memId, tenantId, collUser!.id, 'collector', 'active', ts, ts] as never,
    });
    await c.execute({
      sql: 'INSERT INTO member_head_scopes (tenant_id,membership_id,head_id) VALUES (?,?,?)',
      args: [tenantId, memId, officeHead!.id] as never,
    });
  });

  await page.goto(`/bn/t/${slug}/entry`);
  await expect(page.getByTestId('entry-type-expense')).toHaveCount(0);
  await expect(page.getByTestId('entry-type-locked')).toBeVisible();
  await expect(page.getByTestId('head-chip-OFFICE_INCOME')).toBeVisible();
  await expect(page.getByTestId('head-chip-DONATION')).toHaveCount(0);

  await page.getByTestId('entry-details-toggle').click();
  await expect(page.getByTestId('entry-date-locked')).toBeVisible();
  await expect(page.getByTestId('entry-date-input')).toHaveCount(0);

  // Can post income on assigned OFFICE_INCOME head
  await page.getByTestId('quick-amount-100').click();
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
});

test('checks paper receipt book pages across assigned books, disables save on invalid/used pages, and displays/searches book & page (P13-S15)', async ({
  page,
  browser,
}) => {
  const violations = await watchViolations(page);
  const { slug, tenantId, userId } = await signUpAndCreateInstitution(page);
  const vw = page.viewportSize()!.width;
  const isDesktop = vw >= 1024;

  // 1. No active book assigned -> slip input disabled with hint, optional entry still saves
  await page.goto(`/bn/t/${slug}/entry`);
  const slipInput = page.locator('input[name=slipNumber]');
  await expect(slipInput).toBeDisabled();
  await expect(page.getByTestId('slip-book-hint')).toContainText('কোনো সক্রিয় রসিদ বই বরাদ্দ নেই');

  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('quick-amount-100').click();
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();

  // 2. Assign books 01 [101..150] & 05 [555..600] to admin, and book 09 [901..950] to another member
  const [adminMem] = await rows('SELECT id FROM memberships WHERE tenant_id = ? AND user_id = ?', [tenantId, userId]);
  const ts = Date.now();
  const otherUserId = `u-other-${rnd(6)}`;
  const otherMemId = `m-other-${rnd(6)}`;
  await run(async (c) => {
    await c.execute({
      sql: 'INSERT INTO users (id,name,email,is_super_admin,is_active,created_at,updated_at) VALUES (?,?,?,0,1,?,?)',
      args: [otherUserId, 'Other Staff', `${otherUserId}@example.com`, ts, ts] as never,
    });
    await c.execute({
      sql: 'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      args: [otherMemId, tenantId, otherUserId, 'cashier', 'active', ts, ts] as never,
    });
    await c.execute({
      sql: `INSERT INTO receipt_books (id,tenant_id,book_no,page_from,page_to,created_by,status,created_at,updated_at) VALUES
            (?,?,?,?,?,?,'assigned',?,?),
            (?,?,?,?,?,?,'assigned',?,?),
            (?,?,?,?,?,?,'assigned',?,?)`,
      args: [
        `rb01-${tenantId}`, tenantId, '01', 101, 150, userId, ts, ts,
        `rb05-${tenantId}`, tenantId, '05', 555, 600, userId, ts, ts,
        `rb09-${tenantId}`, tenantId, '09', 901, 950, userId, ts, ts,
      ] as never,
    });
    await c.execute({
      sql: `INSERT INTO receipt_book_assignments (id,tenant_id,book_id,membership_id,page_from,page_to,status,assigned_by,assigned_at) VALUES
            (?,?,?,?,?,?,'active',?,?),
            (?,?,?,?,?,?,'active',?,?),
            (?,?,?,?,?,?,'active',?,?)`,
      args: [
        `rba01-${tenantId}`, tenantId, `rb01-${tenantId}`, adminMem!.id, 101, 150, userId, ts,
        `rba05-${tenantId}`, tenantId, `rb05-${tenantId}`, adminMem!.id, 555, 600, userId, ts,
        `rba09-${tenantId}`, tenantId, `rb09-${tenantId}`, otherMemId, 901, 950, userId, ts,
      ] as never,
    });
  });

  await page.goto(`/bn/t/${slug}/entry`);
  await expect(slipInput).toBeEnabled();
  await expect(page.evaluate(() => document.documentElement.scrollWidth)).resolves.toBeLessThanOrEqual(vw);

  // Valid Bangla page '১২০' -> matches Book 01
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('quick-amount-500').click();
  await slipInput.fill('১২০');
  await expect(page.getByTestId('slip-book-hint')).toContainText('বই ০১');
  await expect(page.getByTestId('slip-book-error')).toHaveCount(0);
  const reviewBtn = page.getByTestId('entry-review-btn');
  await expect(reviewBtn).toBeEnabled();
  await reviewBtn.click();
  await expect(page.getByTestId('confirm-slip')).toContainText('বই ০১ · পৃষ্ঠা ১২০');
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  await expect(page.getByTestId('entry-receipt-slip')).toContainText('বই ০১ · পৃষ্ঠা ১২০');

  // Another entry -> page 120 now marked used; out-of-range, other member's book & non-digits disable save
  await page.getByTestId('entry-another-btn').click();
  for (const badSlip of ['120', '151', '300', '910', 'abc']) {
    await slipInput.fill(badSlip);
    await expect(page.getByTestId('slip-book-error')).toBeVisible();
    await expect(reviewBtn).toBeDisabled();
  }

  // Page 560 -> matches Book 05 and saves
  await page.getByTestId('quick-amount-100').click();
  await slipInput.fill('560');
  await expect(page.getByTestId('slip-book-hint')).toContainText('বই ০৫');
  await expect(reviewBtn).toBeEnabled();
  await reviewBtn.click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();

  // Goods receive with page 125 -> staff receipt shows Book 01 · Page 125; public receipt hides it
  await page.getByTestId('entry-another-btn').click();
  await page.getByTestId('mode-toggle-goods').click();
  await page.getByTestId('goods-description-input').fill('চাল');
  await page.getByTestId('goods-quantity-input').fill('৫');
  await slipInput.fill('125');
  await expect(page.getByTestId('slip-book-hint')).toContainText('বই ০১');
  await reviewBtn.click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  await page.getByTestId('entry-view-receipt-link').click();
  await expect(page.getByTestId('receipt-title')).toContainText('বই ০১ · পৃষ্ঠা ১২৫');

  const [goodsRcpt] = await rows(
    "SELECT r.share_token FROM receipts r JOIN journal_entries j ON j.id = r.entry_id WHERE r.tenant_id = ? AND j.slip_number = '125'",
    [tenantId],
  );
  const anonCtx = await browser.newContext({ viewport: page.viewportSize()! });
  const anonPage = await anonCtx.newPage();
  await anonPage.goto(`/bn/receipt/${String(goodsRcpt!.share_token)}`);
  await expect(anonPage.getByTestId('receipt-no')).toBeVisible();
  await expect(anonPage.getByTestId('receipt-card')).not.toContainText('বই ০১');
  await expect(anonPage.getByTestId('receipt-card')).not.toContainText('পৃষ্ঠা ১২৫');
  await anonCtx.close();

  // Transactions shows book + page and searches by page ('১২০') & book number ('০৫')
  await page.goto(`/bn/t/${slug}/transactions`);
  const rowLoc = isDesktop ? page.getByTestId('tx-table-row') : page.getByTestId('tx-row');
  await expect(rowLoc).toHaveCount(4);

  await page.getByTestId('tx-search').fill('১২০');
  await page.getByTestId('tx-search-submit').click();
  await expect(rowLoc).toHaveCount(1);
  await expect(rowLoc.first()).toContainText('বই ০১ · পৃষ্ঠা ১২০');
  await rowLoc.first().getByRole('button').first().click();
  await expect(page.getByTestId('tx-details-sheet')).toContainText('বই ০১ · পৃষ্ঠা ১২০');
  await page.getByTestId('bottom-sheet-close').click();

  await page.getByTestId('tx-search').fill('০৫');
  await page.getByTestId('tx-search-submit').click();
  await expect(rowLoc).toHaveCount(1);
  await expect(rowLoc.first()).toContainText('বই ০৫ · পৃষ্ঠা ৫৬০');

  expect(await violations()).toEqual([]);
});

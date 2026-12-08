import { readFileSync } from 'node:fs';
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

async function setupWithIncomeReceipt(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('রসিদ অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Receipt Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`রসিদ প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা-১২১৬');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/receipt-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  const tenantId = String(ten!.id);
  const userId = String(usr!.id);

  // Assign paper receipt book 01 (1..100) to admin before recording entry
  const [adminMem] = await rows('SELECT id FROM memberships WHERE tenant_id = ? AND user_id = ?', [tenantId, userId]);
  const rbTs = Date.now();
  await run(async (c) => {
    await c.execute({
      sql: "INSERT INTO receipt_books (id,tenant_id,book_no,page_from,page_to,created_by,status,created_at,updated_at) VALUES (?,?,?,?,?,?,'assigned',?,?)",
      args: [`rb01-${tenantId}`, tenantId, '01', 1, 100, userId, rbTs, rbTs] as never,
    });
    await c.execute({
      sql: "INSERT INTO receipt_book_assignments (id,tenant_id,book_id,membership_id,page_from,page_to,status,assigned_by,assigned_at) VALUES (?,?,?,?,?,?,'active',?,?)",
      args: [`rba01-${tenantId}`, tenantId, `rb01-${tenantId}`, adminMem!.id, 1, 100, userId, rbTs] as never,
    });
  });

  // Navigate to /entry, type memo & payer, post ৳500 receipt
  await page.goto(`/bn/t/${slug}/entry`);
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('quick-amount-500').click();
  await page.locator('input[name=slipNumber]').fill('42');
  await page.getByTestId('entry-details-toggle').click();
  await page.getByTestId('donor-search-input').fill('হাজী রহমতুল্লাহ');
  await page.getByPlaceholder('সংক্ষিপ্ত মন্তব্য লিখুন').fill('SECRET_STAFF_MEMO_991');
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();

  await page.getByTestId('entry-view-receipt-link').click();
  await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/receipts/`));

  const [rcpt] = await rows('SELECT id, entry_id, receipt_no, share_token FROM receipts WHERE tenant_id = ?', [tenantId]);
  return {
    slug,
    tenantId,
    userId,
    receiptId: String(rcpt!.id),
    entryId: String(rcpt!.entry_id),
    receiptNo: String(rcpt!.receipt_no),
    shareToken: String(rcpt!.share_token),
  };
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

test('staff receipt, WhatsApp share, lazy <60 KB Bangla PDF, public share PII isolation, and VOID watermark', async ({ page, browser }) => {
  const violations = await watchViolations(page);
  const { slug, tenantId, userId, receiptId, entryId, receiptNo, shareToken } = await setupWithIncomeReceipt(page);

  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  await expect(page.getByTestId('receipt-no')).toHaveText(receiptNo);
  await expect(page.getByTestId('receipt-title')).toContainText('বই ০১ · পৃষ্ঠা ৪২');
  await expect(page.getByTestId('receipt-words')).toContainText('পাঁচশত টাকা মাত্র');
  await expect(page.getByTestId('receipt-qr')).toBeVisible();
  await expect(page.getByTestId('receipt-void-watermark')).toHaveCount(0);

  // Lazy-load budget check: NotoSansBengali font NOT fetched on initial view
  const initialUrls = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name));
  expect(initialUrls.some((u) => /NotoSansBengali/i.test(u))).toBe(false);

  // WhatsApp link points to wa.me with encoded public share URL
  const waHref = await page.getByTestId('receipt-wa-link').getAttribute('href');
  expect(waHref).toMatch(/^https:\/\/wa\.me\/\?text=/);
  expect(decodeURIComponent(waHref!)).toContain(`/bn/receipt/${shareToken}`);

  // Download PDF triggers real Chrome download < 60 KB starting with %PDF-
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('receipt-pdf-btn').click(),
  ]);
  expect(download.suggestedFilename()).toBe(`${receiptNo}.pdf`);
  const dlPath = await download.path();
  expect(dlPath).toBeTruthy();
  const pdfBytes = readFileSync(dlPath!);
  expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  expect(pdfBytes.length).toBeLessThan(60 * 1024);
  expect(pdfBytes.includes(Buffer.from('/BaseFont /Helvetica'))).toBe(true);

  // Public share page in clean unauthenticated context: zero internal IDs, zero staff memo, noindex, zero CSP violations
  const anonCtx = await browser.newContext({ viewport: page.viewportSize()! });
  const anonPage = await anonCtx.newPage();
  const anonViolations = await watchViolations(anonPage);
  await anonPage.goto(`/bn/receipt/${shareToken}`);
  await expect(anonPage.getByTestId('receipt-no')).toHaveText(receiptNo);
  await expect(anonPage.getByTestId('receipt-card')).not.toContainText('বই ০১');
  await expect(anonPage.getByTestId('receipt-card')).not.toContainText('পৃষ্ঠা ৪২');
  await expect(anonPage.getByTestId('receipt-words')).toContainText('পাঁচশত টাকা মাত্র');
  await expect(anonPage.getByTestId('receipt-qr')).toBeVisible();
  expect(await anonPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw);

  const robots = await anonPage.locator('meta[name="robots"]').getAttribute('content');
  expect(robots).toContain('noindex');

  const publicHtml = await anonPage.content();
  for (const secret of [tenantId, receiptId, entryId, userId, 'SECRET_STAFF_MEMO_991']) {
    expect(publicHtml, `public receipt must not leak ${secret}`).not.toContain(secret);
  }

  // Unknown token -> 404
  const badRes = await anonPage.goto('/bn/receipt/not_a_valid_share_token_00000000');
  expect(badRes!.status()).toBe(404);

  // CR08: inst_admin rotates public share link -> old token returns 404, new token renders receipt
  await page.getByTestId('receipt-rotate-link-btn').click();
  await page.getByTestId('receipt-rotate-link-confirm-btn').click();
  await expect(page.getByTestId('receipt-rotate-status')).toBeVisible();
  let activeShareToken = shareToken;
  await expect.poll(async () => {
    const href = await page.getByTestId('receipt-wa-link').getAttribute('href');
    const m = href ? decodeURIComponent(href).match(/\/bn\/receipt\/([A-Za-z0-9_-]+)/) : null;
    if (m?.[1] && m[1] !== shareToken) {
      activeShareToken = m[1];
      return true;
    }
    return false;
  }).toBe(true);

  const oldRes = await anonPage.goto(`/bn/receipt/${shareToken}`);
  expect(oldRes!.status()).toBe(404);
  await anonPage.goto(`/bn/receipt/${activeShareToken}`);
  await expect(anonPage.getByTestId('receipt-no')).toHaveText(receiptNo);

  expect(await anonViolations()).toEqual([]);
  await anonCtx.close();

  // Reverse the entry via SQL/reversal fixture -> both staff and public receipts show "বাতিল / VOID"
  const voidEntryId = `rev-${rnd(16)}`;
  const ts = Date.now();
  await run(async (c) => {
    await c.execute({
      sql: "INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,amount,is_in_kind,reverses_entry_id,reversal_reason,idempotency_key,created_by,actor_user_id,created_at) VALUES (?,?,?,?,?,?,?,?,0,?,?,?,?,?,?)",
      args: [voidEntryId, tenantId, 'reversal', 'draft', '2026-11-27', 2026, (await rows('SELECT fund_id FROM journal_entries WHERE id = ?', [entryId]))[0]!.fund_id, 50_000, entryId, 'Correction', `rev-k-${rnd(8)}`, userId, userId, ts] as never,
    });
    const origLines = await rows('SELECT account_id,fund_id,head_id,debit,credit FROM journal_lines WHERE entry_id = ?', [entryId]);
    let ln = 1;
    for (const l of origLines) {
      await c.execute({
        sql: 'INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES (?,?,?,?,?,?,?,?,?)',
        args: [`rl-${rnd(10)}-${ln}`, tenantId, voidEntryId, ln++, l.account_id, l.fund_id, l.head_id, l.credit, l.debit] as never,
      });
    }
    await c.execute({ sql: "UPDATE journal_entries SET status='posted', posted_at=? WHERE id=?", args: [ts, voidEntryId] as never });
    await c.execute({ sql: 'UPDATE receipts SET voided_by_entry_id = ? WHERE id = ?', args: [voidEntryId, receiptId] as never });
  });

  await page.reload();
  await expect(page.getByTestId('receipt-void-watermark')).toContainText('বাতিল / VOID');
  await expect(page.getByTestId('receipt-void-notice')).toBeVisible();

  await page.goto(`/en/receipt/${activeShareToken}`);
  await expect(page.getByTestId('receipt-void-watermark')).toContainText('বাতিল / VOID');
  expect(await violations()).toEqual([]);

  // Collector trying to view Admin's staff receipt gets FORBIDDEN error
  await page.goto(`/bn/t/${slug}`);
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-signout').click();
  await expect(page).toHaveURL(/\/bn\/login$/);

  const collM = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('Collector Two');
  await page.locator('input[name=identifier]').fill(collM);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const [collU] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(collM)]);
  await run((c) =>
    c.execute({
      sql: 'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      args: [`mc-${rnd(8)}`, tenantId, collU!.id, 'collector', 'active', Date.now(), Date.now()] as never,
    }),
  );

  await page.goto(`/bn/t/${slug}/receipts/${receiptId}`);
  await expect(page.getByTestId('error-state')).toBeVisible();
  await expect(page.getByTestId('receipt-card')).toHaveCount(0);
});

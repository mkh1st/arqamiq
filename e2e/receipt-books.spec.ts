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

async function setupAdmin(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('দাতা অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Donors Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`দাতা প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/donors-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  return { slug, tenantId: String(ten!.id), userId: String(usr!.id), adminMobile: m };
}

test('creates, assigns, verifies a return and reassigns the remaining pages', async ({ page }) => {
  const { slug, tenantId } = await setupAdmin(page);
  const now = Date.now();
  const receiverId = `receiver-${tenantId}`;
  await rows('INSERT INTO users (id,name,email,created_at,updated_at) VALUES (?,?,?,?,?)',
    [receiverId, 'Next Collector', `${receiverId}@example.com`, now, now]);
  await rows('INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    [`m-${receiverId}`, tenantId, receiverId, 'collector', 'active', now, now]);
  await page.goto(`/en/t/${slug}/receipt-books`);

  const dialog = page.getByRole('dialog');
  const book = (number: string) => page.getByTestId('receipt-book-row').filter({ hasText: number });
  async function create(number: string, from: string, to: string) {
    await page.getByTestId('receipt-book-create').click();
    await dialog.getByLabel('Book number').fill(number);
    await dialog.getByLabel('Page from').fill(from);
    await dialog.getByLabel('Page to').fill(to);
    await dialog.getByTestId('receipt-book-create-submit').click();
  }
  async function assign(number: string, receiver: string) {
    await book(number).getByTestId('receipt-book-assign').click();
    await dialog.getByTestId('receipt-book-receiver').fill(receiver);
    await dialog.getByRole('option', { name: receiver }).click();
    await dialog.getByTestId('receipt-book-assign-submit').click();
    await expect(dialog).toHaveCount(0);
  }
  await create('book-a', '101', '150');
  await expect(dialog).toHaveCount(0);
  await create('book-b', '150', '175');
  await expect(dialog.getByRole('alert')).toContainText('overlaps');
  await dialog.getByTestId('bottom-sheet-close').click();
  await create('book-b', '151', '175');
  await expect(dialog).toHaveCount(0);
  await assign('BOOK-A', 'দাতা অ্যাডমিন');
  await assign('BOOK-B', 'দাতা অ্যাডমিন');
  await expect(page.getByTestId('receipt-book-row')).toHaveCount(2);

  await page.goto(`/en/t/${slug}/entry`);
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('subtype-chip-ZAKAT').click();
  await page.getByTestId('quick-amount-500').click();
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  const [entry] = await rows("SELECT id FROM journal_entries WHERE tenant_id = ? AND type = 'income'", [tenantId]);
  await page.goto(`/en/t/${slug}/transactions`);
  const entryId = String(entry!.id);
  const isDesktop = page.viewportSize()!.width >= 1024;
  await page.getByTestId(isDesktop ? `tx-table-detail-trigger-${entryId}` : `tx-detail-trigger-${entryId}`).click();
  await dialog.getByLabel('Cash receipt book page').fill('১০৫');
  await dialog.getByRole('button', { name: 'Link page' }).click();
  await expect(dialog).toContainText('BOOK-A');
  await expect(dialog.getByRole('button', { name: 'Link page' })).toHaveCount(0);
  await page.goto(`/en/t/${slug}/receipt-books`);

  await book('BOOK-A').getByTestId('receipt-book-return').click();
  await expect(dialog).toContainText('Recorded pages: 105');
  await expect(dialog).toContainText('Collected: ৳500.00');
  await dialog.getByLabel('Last page used').fill('120');
  await expect(dialog).toContainText('Pages without entries: 101–104, 106–120');
  await dialog.getByTestId('receipt-book-return-submit').click();
  await expect(dialog).toHaveCount(0);
  await expect(book('BOOK-A').getByTestId('receipt-book-status')).toHaveText('Available');
  await book('BOOK-A').getByTestId('receipt-book-assign').click();
  await expect(dialog).toContainText('Pages 121–150');
  await dialog.getByTestId('bottom-sheet-close').click();
  await assign('BOOK-A', 'Next Collector');

  await book('BOOK-A').getByRole('link', { name: 'BOOK-A' }).click();
  await expect(page.getByRole('heading', { name: 'Receipt book BOOK-A' })).toBeVisible();
  await expect(page.getByText('Last page used: 120')).toBeVisible();
  await expect(page.getByRole('link', { name: /Page 105.*৳500\.00/ })).toBeVisible();
  await expect(page.getByText('Next Collector', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.getByRole('main').getByRole('link', { name: 'Cash receipt books', exact: true }).click();
  // An untouched book goes back with its full range still usable.
  await book('BOOK-B').getByTestId('receipt-book-return').click();
  await dialog.getByLabel('No page was used').check();
  await dialog.getByTestId('receipt-book-return-submit').click();
  await expect(dialog).toHaveCount(0);
  await book('BOOK-B').getByTestId('receipt-book-assign').click();
  await expect(dialog).toContainText('Pages 151–175');
  await dialog.getByTestId('bottom-sheet-close').click();
  await book('BOOK-B').getByRole('link', { name: 'BOOK-B' }).click();
  await page.getByTestId('receipt-book-complete').click();
  await dialog.getByTestId('receipt-book-complete-submit').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Pages 151–175 · Completed')).toBeVisible();
  await expect(page.getByText('No page was used')).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Cash receipt books', exact: true }).click();
  await expect(book('BOOK-B').getByTestId('receipt-book-assign')).toHaveCount(0);

  const assignments = await rows('SELECT page_from, page_to, last_used_page, return_note FROM receipt_book_assignments WHERE tenant_id = ? ORDER BY page_from', [tenantId]);
  expect(assignments).toMatchObject([
    { page_from: 101, page_to: 150, last_used_page: 120, return_note: null },
    { page_from: 121, page_to: 150, last_used_page: null },
    { page_from: 151, page_to: 175, last_used_page: null },
  ]);
});

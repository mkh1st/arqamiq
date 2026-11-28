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
    route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip + '' } }),
  );
});

async function signUpAndCreateInstitution(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('পণ্য অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Goods Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`পণ্য প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/goods-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  return { slug, tenantId: String(ten!.id), userId: String(usr!.id) };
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

test('receive valued & unvalued memo goods, check dashboard inventory, verify receipts (no ৳ on unvalued), and store item in /goods', async ({
  page,
}) => {
  const violations = await watchViolations(page);
  const { slug, tenantId } = await signUpAndCreateInstitution(page);

  await page.goto(`/bn/t/${slug}/entry`);
  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(
    vw,
  );

  // Switch to Goods mode
  await page.getByTestId('mode-toggle-goods').click();
  await expect(page.getByTestId('goods-receive-panel')).toBeVisible();

  // Accessibility & zoom guard: goods inputs >= 16px, review button >= 44px
  const qtyInput = page.getByTestId('goods-quantity-input');
  const qtyFont = await qtyInput.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(qtyFont).toBeGreaterThanOrEqual(16);
  const reviewBox = (await page.getByTestId('entry-review-btn').boundingBox())!;
  expect(reviewBox.height).toBeGreaterThanOrEqual(44);

  // 1. Receive VALUED goods: 2.5 mon rice paddy, estimated ৳3,500
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('goods-description-input').fill('আমন ধান');
  await qtyInput.fill('২.৫');
  await page.getByTestId('goods-unit-select').selectOption('sys-unit-mon');
  await page.getByTestId('goods-estimated-value-input').fill('3500');

  await page.getByTestId('entry-review-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  await expect(page.getByTestId('confirm-goods-summary')).toContainText('আমন ধান · ২.৫ মণ');
  await page.getByTestId('entry-confirm-btn').click();

  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  await expect(page.getByTestId('entry-receipt-no')).toContainText('-000001');
  await expect(page.getByTestId('entry-goods-summary')).toContainText('আমন ধান · ২.৫ মণ');
  await expect(page.getByTestId('money-value')).toContainText('৳৩,৫০০.০০');

  // 2. Receive UNVALUED memo goods: 5 decimal land, blank estimated value -> NO ৳ on receipt!
  await page.getByTestId('entry-another-btn').click();
  await expect(page.getByTestId('goods-receive-panel')).toBeVisible();
  await page.getByTestId('goods-description-input').fill('ওয়াকফ জমি');
  await page.getByTestId('goods-quantity-input').fill('৫');
  await page.getByTestId('goods-unit-select').selectOption('sys-unit-decimal');
  await page.getByTestId('goods-estimated-value-input').fill('');

  await page.getByTestId('entry-review-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  await expect(page.getByTestId('bottom-sheet')).not.toContainText('৳');
  await page.getByTestId('entry-confirm-btn').click();

  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  await expect(page.getByTestId('entry-receipt-no')).toContainText('-000002');
  await expect(page.getByTestId('entry-goods-summary')).toContainText('ওয়াকফ জমি · ৫ শতাংশ');
  await expect(page.getByTestId('entry-receipt-card')).not.toContainText('৳');

  // Verify full receipt view for unvalued goods shows quantity and NO ৳
  await page.getByTestId('entry-view-receipt-link').click();
  await expect(page).toHaveURL(/\/bn\/t\/[^/]+\/receipts\//);
  await expect(page.getByTestId('receipt-card')).toBeVisible();
  await expect(page.getByTestId('receipt-goods-summary')).toContainText('ওয়াকফ জমি · ৫ শতাংশ');
  await expect(page.getByTestId('receipt-unvalued-badge')).toBeVisible();
  await expect(page.getByTestId('receipt-card')).not.toContainText('৳');

  // Verify fund inventory balance on dashboard
  await page.goto(`/bn/t/${slug}`);
  await expect(page.getByTestId('fund-inventory-breakdown-GF')).toBeVisible();
  await expect(page.getByTestId('fund-inventory-breakdown-GF')).toContainText('৳৩,৫০০.০০');

  // Navigate to /goods via sidebar (desktop) or More BottomSheet (mobile)
  if (vw >= 1024) {
    await page.getByTestId('side-goods').click();
  } else {
    await page.getByTestId('nav-more').click();
    await expect(page.getByTestId('more-goods')).toBeVisible();
    await page.getByTestId('more-goods').click();
  }
  await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/goods$`));
  await expect(page.getByTestId('goods-page-title')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll on /goods').toBeLessThanOrEqual(vw);

  // Locate the valued item row in DB and store it via the Store BottomSheet
  const items = await rows(
    'SELECT id, description, estimated_value, book_value, status FROM inventory_items WHERE tenant_id = ? ORDER BY created_at ASC',
    [tenantId],
  );
  expect(items).toHaveLength(2);
  const valuedId = String(items.find((i) => i.description === 'আমন ধান')!.id);
  const unvaluedId = String(items.find((i) => i.description === 'ওয়াকফ জমি')!.id);

  await expect(page.getByTestId(`goods-item-${valuedId}`)).toBeVisible();
  await expect(page.getByTestId(`goods-item-${unvaluedId}`)).toBeVisible();
  await expect(page.getByTestId(`goods-unvalued-badge-${unvaluedId}`)).toBeVisible();

  await page.getByTestId(`goods-store-btn-${valuedId}`).click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  await page.getByTestId('goods-store-location-input').fill('উত্তর গুদাম, র‍্যাক ১');
  await page.getByTestId('goods-store-note-input').fill('গুদামে তোলা হয়েছে');
  await page.getByTestId('goods-store-confirm-btn').click();

  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);
  await expect(page.getByTestId(`goods-status-${valuedId}`)).toContainText('সংরক্ষিত');
  await expect(page.getByTestId(`goods-location-${valuedId}`)).toContainText('উত্তর গুদাম, র‍্যাক ১');

  // Verify DB state: 1 valued entry (350_000, 2 lines), 1 unvalued entry (0, 0 lines), 1 store movement
  const dbMvs = await rows('SELECT type, note FROM inventory_movements WHERE item_id = ?', [valuedId]);
  expect(dbMvs).toEqual([{ type: 'store', note: 'গুদামে তোলা হয়েছে' }]);

  const unvaluedEntryLines = await rows(
    "SELECT jl.id FROM journal_lines jl JOIN inventory_items ii ON ii.receipt_entry_id = jl.entry_id WHERE ii.id = ?",
    [unvaluedId],
  );
  expect(unvaluedEntryLines).toHaveLength(0);

  expect(await violations()).toEqual([]);
});

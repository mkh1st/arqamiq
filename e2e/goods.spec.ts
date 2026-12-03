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

  // 3. Partial SELL with gain: 1 mon of 2.5 mon (B = ৳1,400) sold for ৳1,800 (gain = ৳400)
  await page.getByTestId(`goods-sell-btn-${valuedId}`).click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  const sellQtyInput = page.getByTestId('goods-sell-qty-input');
  expect(await sellQtyInput.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  const sellBtnBox = (await page.getByTestId('goods-sell-confirm-btn').boundingBox())!;
  expect(sellBtnBox.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll on sell sheet').toBeLessThanOrEqual(vw);

  await sellQtyInput.fill('১');
  await page.getByTestId('goods-sell-proceeds-input').fill('১৮০০');
  await page.getByTestId('goods-sell-note-input').fill('খুচরা বিক্রয়');
  await expect(page.getByTestId('goods-sell-preview')).toContainText('৳১,৪০০.০০');
  await expect(page.getByTestId('goods-sell-preview')).toContainText('৳৪০০.০০');
  await page.getByTestId('goods-sell-confirm-btn').click();

  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);
  await expect(page.getByTestId(`goods-status-${valuedId}`)).toContainText('আংশিক নিষ্পত্তি');
  await expect(page.getByTestId(`goods-qty-${valuedId}`)).toContainText('১.৫ মণ');
  await expect(page.getByTestId(`goods-book-value-${valuedId}`)).toContainText('৳২,১০০.০০');

  // 4. Partial DISTRIBUTE: 0.5 mon of remaining 1.5 mon (B = ৳700 -> GOODS_DIST)
  await page.getByTestId(`goods-distribute-btn-${valuedId}`).click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  await page.getByTestId('goods-distribute-qty-input').fill('০.৫');
  await page.getByTestId('goods-distribute-note-input').fill('এতিম ছাত্রদের বিতরণ');
  await expect(page.getByTestId('goods-distribute-preview')).toContainText('৳৭০০.০০');
  await page.getByTestId('goods-distribute-confirm-btn').click();

  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);
  await expect(page.getByTestId(`goods-status-${valuedId}`)).toContainText('আংশিক নিষ্পত্তি');
  await expect(page.getByTestId(`goods-qty-${valuedId}`)).toContainText('১ মণ');
  await expect(page.getByTestId(`goods-book-value-${valuedId}`)).toContainText('৳১,৪০০.০০');

  // 5. Final admin WRITE-OFF: remaining 1 mon (B = ৳1,400 -> zero dust!)
  await page.getByTestId(`goods-writeoff-btn-${valuedId}`).click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  await page.getByTestId('goods-writeoff-reason-input').fill('বর্ষায় ভিজে নষ্ট হয়েছে');
  await expect(page.getByTestId('goods-writeoff-preview')).toContainText('৳১,৪০০.০০');
  await page.getByTestId('goods-writeoff-confirm-btn').click();

  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);
  await expect(page.getByTestId(`goods-status-${valuedId}`)).toContainText('বিনষ্ট/বাদ');
  await expect(page.getByTestId(`goods-book-value-${valuedId}`)).toContainText('৳০.০০');

  // Filter pill for written_off shows valuedId and hides unvaluedId
  await page.getByTestId('goods-filter-written_off').click();
  await expect(page.getByTestId(`goods-item-${valuedId}`)).toBeVisible();
  await expect(page.getByTestId(`goods-item-${unvaluedId}`)).toHaveCount(0);
  await page.getByTestId('goods-filter-all').click();

  // Verify DB state after 3-part disposal: remaining_milli = 0, book_value = 0, and 3 disposal entries posted
  const [finalValued] = await rows(
    'SELECT remaining_milli, book_value, status FROM inventory_items WHERE id = ?',
    [valuedId],
  );
  expect(finalValued).toEqual({ remaining_milli: 0, book_value: 0, status: 'written_off' });

  const mvTypes = await rows(
    'SELECT type, quantity_milli, book_value_out, proceeds FROM inventory_movements WHERE item_id = ? ORDER BY created_at ASC',
    [valuedId],
  );
  expect(mvTypes).toEqual([
    { type: 'store', quantity_milli: 2500, book_value_out: 0, proceeds: 0 },
    { type: 'sell', quantity_milli: 1000, book_value_out: 140_000, proceeds: 180_000 },
    { type: 'distribute', quantity_milli: 500, book_value_out: 70_000, proceeds: 0 },
    { type: 'write_off', quantity_milli: 1000, book_value_out: 140_000, proceeds: 0 },
  ]);

  expect(await violations()).toEqual([]);
});

test('sell valued goods at loss (P < B) and sell unvalued goods (GOODS_GAIN) in /goods across viewports', async ({
  page,
}) => {
  const violations = await watchViolations(page);
  const { slug, tenantId } = await signUpAndCreateInstitution(page);

  // Receive 1 valued item (2 pieces, ৳2,000) and 1 unvalued item (3 pieces)
  const entryPath = `/bn/t/${slug}/entry?mode=goods`;
  const beforeHydration = await page.request.get(entryPath);
  const goodsPanel = (await beforeHydration.text()).match(/<(?:div|fieldset)\b[^>]*data-testid="goods-receive-panel"[^>]*>/)?.[0];
  expect(goodsPanel ?? '', 'goods inputs are disabled in the server response').toMatch(/^<fieldset\b[^>]*\bdisabled=""/);
  await page.goto(entryPath);
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('goods-description-input').fill('সেলাই মেশিন');
  await page.getByTestId('goods-quantity-input').fill('২');
  await page.getByTestId('goods-unit-select').selectOption('sys-unit-piece');
  await page.getByTestId('goods-estimated-value-input').fill('2000');
  await page.getByTestId('entry-review-btn').click();
  await expect(page.getByTestId('entry-confirm-btn')).toBeVisible();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();

  await page.getByTestId('entry-another-btn').click();
  await page.getByTestId('goods-description-input').fill('পুরাতন বই');
  await page.getByTestId('goods-quantity-input').fill('৩');
  await page.getByTestId('goods-unit-select').selectOption('sys-unit-piece');
  await page.getByTestId('goods-estimated-value-input').fill('');
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();

  await page.goto(`/bn/t/${slug}/goods`);
  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll on /goods').toBeLessThanOrEqual(vw);

  const items = await rows(
    'SELECT id, description FROM inventory_items WHERE tenant_id = ? ORDER BY created_at ASC',
    [tenantId],
  );
  const machineId = String(items.find((i) => i.description === 'সেলাই মেশিন')!.id);
  const booksId = String(items.find((i) => i.description === 'পুরাতন বই')!.id);

  // Sell all 2 sewing machines (B = ৳2,000) at a loss for ৳1,500 (loss = ৳500)
  await page.getByTestId(`goods-sell-btn-${machineId}`).click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  await page.getByTestId('goods-sell-proceeds-input').fill('1500');
  await expect(page.getByTestId('goods-sell-preview')).toContainText('৳২,০০০.০০');
  await expect(page.getByTestId('goods-sell-preview')).toContainText('৳৫০০.০০');
  await page.getByTestId('goods-sell-confirm-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);
  await expect(page.getByTestId(`goods-status-${machineId}`)).toContainText('বিক্রিত');
  await expect(page.getByTestId(`goods-book-value-${machineId}`)).toContainText('৳০.০০');

  // Sell 1 of 3 unvalued books for ৳300 -> GOODS_GAIN ৳300, status partially_disposed
  await page.getByTestId(`goods-sell-btn-${booksId}`).click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  await page.getByTestId('goods-sell-qty-input').fill('1');
  await page.getByTestId('goods-sell-proceeds-input').fill('300');
  await page.getByTestId('goods-sell-confirm-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);
  await expect(page.getByTestId(`goods-status-${booksId}`)).toContainText('আংশিক নিষ্পত্তি');

  // Verify ledger trial balance = 0 and GOODS_LOSS / GOODS_GAIN lines exist
  const [tb] = await rows('SELECT COALESCE(SUM(balance), 0) AS total FROM ledger_accounts WHERE tenant_id = ?', [
    tenantId,
  ]);
  expect(tb!.total).toBe(0);

  const lossAndGain = await rows(
    "SELECT h.code, la.balance FROM ledger_accounts la JOIN heads h ON h.id = la.head_id WHERE la.tenant_id = ? AND h.code IN ('GOODS_LOSS', 'GOODS_GAIN') ORDER BY h.code",
    [tenantId],
  );
  expect(lossAndGain).toEqual([
    { code: 'GOODS_GAIN', balance: -30_000 },
    { code: 'GOODS_LOSS', balance: 50_000 },
  ]);

  expect(await violations()).toEqual([]);
});

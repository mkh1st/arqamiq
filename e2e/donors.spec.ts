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

test('donor directory CRUD, PIN reset (no plain PIN in DB/audit), quick-add in /entry & link income to donor', async ({ page }) => {
  const violations = await watchViolations(page);
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  const { slug, tenantId, userId } = await setupAdmin(page);
  const vw = page.viewportSize()!.width;
  const isDesktop = vw >= 1024;

  // Navigate to Donors page via responsive nav (desktop sidebar vs mobile More sheet)
  if (isDesktop) {
    await page.getByTestId('side-donors').click();
  } else {
    await page.getByTestId('nav-more').click();
    await expect(page.getByTestId('more-donors')).toBeVisible();
    await page.getByTestId('more-donors').click();
  }
  await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/donors$`));
  await expect(page.getByTestId('donors-page-title')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  // Touch target >= 44px and input font-size >= 16px
  for (const tid of ['donor-search-input', 'add-donor-btn']) {
    const b = (await page.getByTestId(tid).boundingBox())!;
    expect(b.height, `${tid} height >= 44px`).toBeGreaterThanOrEqual(44);
  }
  const searchFont = await page.getByTestId('donor-search-input').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(searchFont).toBeGreaterThanOrEqual(16);

  // Founder is automatically registered as donor D-0001
  await expect(page.getByTestId('donor-code-D-0001')).toBeVisible();

  // 1. Create donor D-0002 with initial PIN
  const donorMobile1 = mobile();
  await page.getByTestId('add-donor-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  const donorName = page.getByTestId('donor-form-name');
  await donorName.click();
  await donorName.pressSequentially('Haji Abdul Karim');
  await expect(donorName).toHaveValue('Haji Abdul Karim');
  await expect(donorName).toBeFocused();
  await page.getByTestId('donor-form-nameBn').fill('হাজী আব্দুল করিম');
  await page.getByTestId('donor-form-mobile').fill(donorMobile1);
  await page.getByTestId('donor-form-address').fill('Mirpur, Dhaka');
  await page.getByTestId('donor-form-submit').click();

  await expect(page.getByTestId('donor-pin-sheet')).toBeVisible();
  await expect(page.getByTestId('donor-pin-code')).toHaveText('D-0002');
  const initialPin = (await page.getByTestId('donor-pin-value').innerText()).trim();
  expect(initialPin).toMatch(/^\d{6}$/);
  await page.getByTestId('donor-pin-done-btn').click();
  await expect(page.getByTestId('donor-pin-sheet')).toHaveCount(0);

  await expect(page.getByTestId('donor-code-D-0002')).toBeVisible();
  await expect(page.getByTestId('donor-reset-pin-D-0002')).toHaveCount(0);
  await expect(page.getByTestId('donor-toggle-D-0002')).toHaveCount(0);
  for (const tid of ['donor-edit-D-0002']) {
    const b = (await page.getByTestId(tid).boundingBox())!;
    expect(b.height, `${tid} height >= 44px`).toBeGreaterThanOrEqual(44);
  }

  // 2. Edit donor
  await page.getByTestId('donor-edit-D-0002').click();
  await page.getByTestId('donor-form-address').fill('Uttara, Dhaka');
  await page.getByTestId('donor-form-submit').click();
  await expect(page.getByTestId('bottom-sheet')).toHaveCount(0);
  await expect(page.getByTestId('donor-list')).toContainText('Uttara, Dhaka');

  // 3. Reset PIN -> verify new PIN is generated and never stored in clear in DB or audit_logs
  await page.getByTestId('donor-code-D-0002').click();
  await page.getByTestId('donor-reset-pin-D-0002').click();
  await page.getByTestId('confirm-reset-pin-btn').click();
  await expect(page.getByTestId('donor-pin-sheet')).toBeVisible();
  const resetPin = (await page.getByTestId('donor-pin-value').innerText()).trim();
  expect(resetPin).toMatch(/^\d{6}$/);
  await page.getByTestId('donor-pin-done-btn').click();

  const [d1Row] = await rows("SELECT id, pin_hash FROM donors WHERE tenant_id = ? AND donor_code = 'D-0002'", [tenantId]);
  expect(String(d1Row!.pin_hash)).toMatch(/^scrypt\$[0-9a-f]+\$[0-9a-f]+$/);
  expect(String(d1Row!.pin_hash)).not.toContain(resetPin);

  const resetAudits = await rows(
    "SELECT after FROM audit_logs WHERE tenant_id = ? AND entity_id = ? AND action = 'donor.pin.reset'",
    [tenantId, String(d1Row!.id)],
  );
  expect(resetAudits).toHaveLength(1);
  expect(JSON.parse(String(resetAudits[0]!.after))).toEqual({ pinReset: true });
  expect(String(resetAudits[0]!.after)).not.toContain(resetPin);

  // 4. Soft-deactivate & reactivate donor
  await page.getByTestId('donor-toggle-D-0002').click();
  await page.goto(`/bn/t/${slug}/donors`);
  await expect(page.getByTestId('donor-code-D-0002')).toHaveCount(0);
  await page.getByTestId('donor-show-inactive').check();
  await expect(page.getByTestId('donor-code-D-0002')).toBeVisible();
  await page.getByTestId('donor-code-D-0002').click();
  await page.getByTestId('donor-toggle-D-0002').click();

  // 5. Search by Bangla name
  await page.goto(`/bn/t/${slug}/donors`);
  await page.getByTestId('donor-search-input').fill('করিম');
  await expect(page.getByTestId('donor-code-D-0002')).toBeVisible();
  await page.getByTestId('donor-search-input').fill('');

  // 6. Assign book 01 (301..350), navigate to /entry, quick-add donor D-0003 inside EntryForm, and post income linked to donor
  const [adminMem] = await rows('SELECT id FROM memberships WHERE tenant_id = ? AND user_id = ?', [tenantId, userId]);
  const rbTs = Date.now();
  await run(async (c) => {
    await c.execute({
      sql: "INSERT INTO receipt_books (id,tenant_id,book_no,page_from,page_to,created_by,status,created_at,updated_at) VALUES (?,?,?,?,?,?,'assigned',?,?)",
      args: [`rb01-${tenantId}`, tenantId, '01', 301, 350, userId, rbTs, rbTs] as never,
    });
    await c.execute({
      sql: "INSERT INTO receipt_book_assignments (id,tenant_id,book_id,membership_id,page_from,page_to,status,assigned_by,assigned_at) VALUES (?,?,?,?,?,?,'active',?,?)",
      args: [`rba01-${tenantId}`, tenantId, `rb01-${tenantId}`, adminMem!.id, 301, 350, userId, rbTs] as never,
    });
  });

  await page.goto(`/bn/t/${slug}/entry`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'entry no horizontal scroll').toBeLessThanOrEqual(vw);

  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('quick-amount-500').click();
  await page.getByTestId('entry-details-toggle').click();

  const qaMobile = mobile();
  await page.getByTestId('quick-add-donor-btn').click();
  await expect(page.getByTestId('quick-add-donor-sheet')).toBeVisible();
  await page.getByTestId('qa-donor-name').fill('Moulana Jalal');
  await page.getByTestId('qa-donor-nameBn').fill('মাওলানা জালাল');
  await page.getByTestId('qa-donor-mobile').fill(qaMobile);
  await page.getByTestId('qa-donor-submit').click();

  await expect(page.getByTestId('selected-donor-chip')).toBeVisible();
  await expect(page.getByTestId('selected-donor-chip')).toContainText('D-0003');

  await page.locator('input[name=slipNumber]').fill('321');
  await page.getByTestId('entry-review-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toContainText('মাওলানা জালাল (D-0003)');
  await page.getByTestId('entry-confirm-btn').click();

  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  await expect(page.getByTestId('entry-receipt-card')).toContainText('মাওলানা জালাল (D-0003)');

  const [d2Row] = await rows("SELECT id FROM donors WHERE tenant_id = ? AND donor_code = 'D-0003'", [tenantId]);
  const [jeRow] = await rows('SELECT donor_id, payer_name FROM journal_entries WHERE tenant_id = ?', [tenantId]);
  expect(String(jeRow!.donor_id)).toBe(String(d2Row!.id));
  expect(jeRow!.payer_name).toBeNull();

  // Full receipt also displays Donor ID D-0003
  await page.getByTestId('entry-view-receipt-link').click();
  await expect(page.getByTestId('receipt-no')).toBeVisible();
  await expect(page.locator('main')).toContainText('D-0003');

  await page.goto(`/bn/t/${slug}/donors`);
  await page.getByRole('link', { name: 'মাওলানা জালাল' }).click();
  await expect(page.getByRole('table').filter({ hasText: 'বই ০১ · পৃষ্ঠা ৩২১' })).toBeVisible();

  expect(consoleErrors, 'zero console errors').toEqual([]);
  expect(await violations(), 'zero CSP violations').toEqual([]);
});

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

async function watchViolations(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

async function setupShareFixture(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('শেয়ার অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Share Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`শেয়ার প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা-১২১৬');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/share-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  const tenantId = String(ten!.id);
  const userId = String(usr!.id);

  // Create two donors in tenant A and one donor in an unrelated tenant B
  const donor1Id = `don1-${rnd(12)}`;
  const donor2Id = `don2-${rnd(12)}`;
  const otherTenantId = `oth-ten-${rnd(10)}`;
  const otherDonorId = `oth-don-${rnd(10)}`;
  const ts = Date.now();

  await run(async (c) => {
    await c.execute({
      sql: 'INSERT INTO tenants (id,slug,name,mobile,address,receipt_prefix,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      args: [otherTenantId, `other-${rnd(6)}`, 'Other Tenant Org', '+8801900000009', 'Sylhet', 'OT', 'active', userId, ts, ts] as never,
    });
    await c.execute({
      sql: 'INSERT INTO donors (id,tenant_id,donor_code,name,mobile,pin_hash,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,1,?,?,?)',
      args: [donor1Id, tenantId, `D1${rnd(6)}`, 'হাজী আব্দুল করিম', '01712345678', 'SECRET_DONOR_PIN_HASH', userId, ts, ts] as never,
    });
    await c.execute({
      sql: 'INSERT INTO donors (id,tenant_id,donor_code,name,mobile,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?,?)',
      args: [donor2Id, tenantId, `D2${rnd(6)}`, 'জানাবা ফাতেমা', '+8801812345678', userId, ts, ts] as never,
    });
    await c.execute({
      sql: 'INSERT INTO donors (id,tenant_id,donor_code,name,mobile,is_active,created_by,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?,?)',
      args: [otherDonorId, otherTenantId, `DX${rnd(6)}`, 'CrossTenant Secret Donor', '01999887766', userId, ts, ts] as never,
    });
  });

  // Post a receipt through the real /entry UI
  await page.goto(`/bn/t/${slug}/entry`);
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('quick-amount-500').click();
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();
  await page.getByTestId('entry-view-receipt-link').click();
  await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/receipts/`));

  const [rcpt] = await rows('SELECT id, entry_id, receipt_no, share_token FROM receipts WHERE tenant_id = ?', [tenantId]);
  const receiptId = String(rcpt!.id);

  // Link Donor One to the posted receipt so staff receipt pre-fills Donor One's phone
  await run(async (c) => {
    await c.execute({ sql: 'UPDATE receipts SET donor_id = ? WHERE id = ?', args: [donor1Id, receiptId] as never });
  });
  await page.reload();

  return {
    slug,
    tenantId,
    userId,
    donor1Id,
    donor2Id,
    receiptId,
    receiptNo: String(rcpt!.receipt_no),
    shareToken: String(rcpt!.share_token),
  };
}

test('WhatsApp share: wa.me link normalization, editable templates, Web Share fallback & mocked mobile share sheet, bulk checklist, audit without body', async ({
  page,
  context,
}) => {
  const violations = await watchViolations(page);
  const { slug, tenantId, donor1Id, donor2Id, receiptId, receiptNo, shareToken } = await setupShareFixture(page);

  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw);

  // Direct link uses normalized donor phone (E.164 without +) + Bangla encoded share URL
  const directHref = await page.getByTestId('receipt-wa-link').getAttribute('href');
  expect(directHref).toMatch(/^https:\/\/wa\.me\/8801712345678\?text=/);
  expect(decodeURIComponent(directHref!)).toContain(`/bn/receipt/${shareToken}`);

  // Open WhatsApp Share Sheet
  await page.getByTestId('receipt-share-options-btn').click();
  await expect(page.getByTestId('bottom-sheet')).toBeVisible();
  await expect(page.getByTestId('share-no-secrets-notice')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw);

  // Message defaults to donor greeting without any PIN/password
  const initialMsg = await page.getByTestId('share-message-input').inputValue();
  expect(initialMsg).toContain('হাজী আব্দুল করিম');
  expect(initialMsg).not.toContain('SECRET_DONOR_PIN_HASH');
  expect(initialMsg).not.toMatch(/\bpin\b|\bpassword\b/i);

  // Switch template language to EN, then edit text & enter Bangla digits phone -> verify live normalized href
  await page.getByTestId('share-lang-en').click();
  await expect(page.getByTestId('share-message-input')).toHaveValue(/Assalamu Alaikum/);

  const customMarker = `CUSTOM_BODY_${rnd(6)}`;
  await page.getByTestId('share-message-input').fill(`ধন্যবাদ রসিদ ${receiptNo} — ${customMarker}`);
  await page.getByTestId('share-phone-input').fill('০১৭১১২২৩৩৪৪');
  await expect(page.getByTestId('share-phone-status')).toContainText('wa.me/8801711223344');

  const sheetHref = await page.getByTestId('share-wa-send-link').getAttribute('href');
  expect(sheetHref).toMatch(/^https:\/\/wa\.me\/8801711223344\?text=/);
  expect(decodeURIComponent(sheetHref!)).toContain(customMarker);

  // Real browser feature detection matches actual navigator capability cleanly
  const browserNativeCanShare = await page.evaluate(() => {
    try {
      return typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([''], 'p.pdf', { type: 'application/pdf' })] });
    } catch {
      return false;
    }
  });
  await expect(page.getByTestId('share-file-btn')).toHaveAttribute('data-supports-web-share', browserNativeCanShare ? 'true' : 'false');

  // Unsupported browser fallback path (desktop / browser without file share): downloads PDF + shows fallback notice
  const fallbackPage = await context.newPage();
  await fallbackPage.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
  });
  await fallbackPage.goto(`/bn/t/${slug}/receipts/${receiptId}`);
  await fallbackPage.getByTestId('receipt-share-options-btn').click();
  await expect(fallbackPage.getByTestId('share-file-btn')).toHaveAttribute('data-supports-web-share', 'false');
  const [download] = await Promise.all([
    fallbackPage.waitForEvent('download'),
    fallbackPage.getByTestId('share-file-btn').click(),
  ]);
  expect(download.suggestedFilename()).toBe(`${receiptNo}.pdf`);
  const dlBytes = readFileSync((await download.path())!);
  expect(dlBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  await expect(fallbackPage.getByTestId('share-file-fallback-notice')).toBeVisible();
  await fallbackPage.close();

  // Multi-recipient checklist: notice about Business API, strict tenant isolation, one-tap done marking
  await page.getByTestId('share-tab-bulk').click();
  await expect(page.getByTestId('share-bulk-api-notice')).toBeVisible();
  await expect(page.getByTestId(`bulk-wa-link-${donor1Id}`)).toBeVisible();
  await expect(page.getByTestId(`bulk-wa-link-${donor2Id}`)).toBeVisible();
  await expect(page.getByTestId('share-bulk-checklist')).not.toContainText('CrossTenant Secret Donor');
  await expect(page.getByTestId('share-bulk-checklist')).not.toContainText('8801999887766');

  const bulk1Href = await page.getByTestId(`bulk-wa-link-${donor1Id}`).getAttribute('href');
  expect(bulk1Href).toMatch(/^https:\/\/wa\.me\/8801712345678\?text=/);

  // Intercept popup window opened by target="_blank" so page stays focused cleanly
  const popupPromise = context.waitForEvent('page');
  await page.getByTestId(`bulk-wa-link-${donor1Id}`).click();
  const popup = await popupPromise.catch(() => null);
  await popup?.close().catch(() => {});

  await expect(page.getByTestId('share-bulk-progress')).toContainText('1 / 2');
  await expect(page.getByTestId(`bulk-undo-${donor1Id}`)).toBeVisible();

  // Verify share audit row exists and NEVER stores the edited custom message body or PIN
  await expect
    .poll(async () => {
      const audits = await rows("SELECT action, entity_id, after FROM audit_logs WHERE tenant_id = ? AND action = 'share.whatsapp'", [tenantId]);
      return audits.length;
    })
    .toBeGreaterThanOrEqual(2);

  const audits = await rows("SELECT action, entity_id, after FROM audit_logs WHERE tenant_id = ? AND action = 'share.whatsapp'", [tenantId]);
  const allAuditJson = JSON.stringify(audits);
  expect(allAuditJson).toContain(receiptId);
  expect(allAuditJson).not.toContain(customMarker);
  expect(allAuditJson).not.toContain('SECRET_DONOR_PIN_HASH');

  // Feature-detected mobile Web Share API path (simulated via addInitScript on clean tab)
  const mobilePage = await context.newPage();
  await mobilePage.addInitScript(() => {
    (window as unknown as { __shared: unknown[] }).__shared = [];
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: (data?: ShareData) => Boolean(data && Array.isArray(data.files) && data.files.length > 0),
    });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: ShareData) => {
        const files = (data.files ?? []).map((f) => ({ name: f.name, type: f.type, size: f.size }));
        (window as unknown as { __shared: unknown[] }).__shared.push({ title: data.title, files });
      },
    });
  });

  await mobilePage.goto(`/bn/t/${slug}/receipts/${receiptId}`);
  await mobilePage.getByTestId('receipt-share-options-btn').click();
  await expect(mobilePage.getByTestId('share-file-btn')).toHaveAttribute('data-supports-web-share', 'true');
  await mobilePage.getByTestId('share-file-btn').click();
  await expect(mobilePage.getByTestId('share-file-shared-notice')).toBeVisible();

  const sharedCalls = await mobilePage.evaluate(() => (window as unknown as { __shared: Array<{ files: Array<{ name: string; type: string; size: number }> }> }).__shared);
  expect(sharedCalls).toHaveLength(1);
  expect(sharedCalls[0]!.files[0]!.name).toBe(`${receiptNo}.pdf`);
  expect(sharedCalls[0]!.files[0]!.type).toBe('application/pdf');
  expect(sharedCalls[0]!.files[0]!.size).toBeGreaterThan(1000);
  await mobilePage.close();

  expect(await violations()).toEqual([]);
});

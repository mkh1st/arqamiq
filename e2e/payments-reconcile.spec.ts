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
    route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': `${ip}` } }),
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

test('static Bangla QR display, pending bank/QR submission, cashier reconciliation with fee, rejection, and duplicate TrxID guard across 360/375/1280px', async ({
  page,
}) => {
  const violations = await watchViolations(page);
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  // 1. Sign up & create institution
  const adminMobile = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('সমন্বয় অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(adminMobile);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Payments Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`পেমেন্ট প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/payments-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(adminMobile)]);
  const tenantId = String(ten!.id);
  expect(usr?.id).toBeTruthy();

  // Seed active bank & bangla_qr payment methods
  const ts = Date.now();
  const bankPmId = `pm-e2e-bank-${tag}`;
  const bqrPmId = `pm-e2e-bqr-${tag}`;
  await run(async (c) => {
    await c.execute({
      sql: 'INSERT INTO payment_methods (id,tenant_id,type,label,account_number,config_encrypted,is_active,created_at) VALUES (?,?,?,?,?,NULL,1,?),(?,?,?,?,?,NULL,1,?)',
      args: [
        bankPmId, tenantId, 'bank', 'ইসলামী ব্যাংক', '205099887766', ts,
        bqrPmId, tenantId, 'bangla_qr', 'প্রতিষ্ঠান বাংলা QR', '01711889900', ts + 1,
      ] as never,
    });
  });

  // Mock R2 PUT for slip upload
  await page.route('https://e2e-only-account.r2.cloudflarestorage.com/**', async (route) => {
    await route.fulfill({ status: 200, body: '' });
  });

  // 2. Open /bn/t/[slug]/payments and check layout geometry
  const vw = page.viewportSize()!.width;
  await page.goto(`/bn/t/${slug}/payments`);
  await expect(page.getByTestId('payments-title')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  const submitBtnBox = (await page.getByTestId('submit-manual-payment-btn').boundingBox())!;
  expect(submitBtnBox.height, 'submit button height >= 44').toBeGreaterThanOrEqual(44);

  // 3. Static Bangla QR card is rendered cleanly with SVG and account number
  await expect(page.getByTestId(`bangla-qr-card-${bqrPmId}`)).toBeVisible();
  await expect(page.getByTestId(`bangla-qr-svg-${bqrPmId}`)).toBeVisible();
  await expect(page.getByTestId(`bangla-qr-account-${bqrPmId}`)).toContainText('01711889900');

  // 4. Submit a Bangla QR pending payment (৳2,000)
  await page.getByTestId('provider-toggle-bangla_qr').click();
  await page.getByTestId('manual-pm-select').selectOption(bqrPmId);
  await page.getByTestId('manual-amount-input').fill('২০০০');
  await page.getByTestId('manual-reference-input').fill(`QR-E2E-${tag}`);
  await page.getByTestId('manual-payer-name-input').fill('মোঃ হাসান');
  await page.getByTestId('submit-manual-payment-btn').click();

  await expect(page.getByTestId('payments-banner')).toBeVisible();
  await expect(page.getByTestId('pending-queue-count')).toHaveText('1');

  const [bqrIntent] = await rows(
    "SELECT id FROM payment_intents WHERE tenant_id = ? AND provider = 'bangla_qr' AND status = 'pending'",
    [tenantId],
  );
  const bqrIntentId = String(bqrIntent!.id);
  await expect(page.getByTestId(`pending-intent-${bqrIntentId}`)).toBeVisible();

  // 5. Reconcile Bangla QR pending payment with statement TrxID and ৳30 fee
  const uniqueTxn = `BQR-STMT-${tag}`;
  await page.getByTestId(`reconcile-btn-${bqrIntentId}`).click();
  await expect(page.getByTestId('reconcile-sheet-form')).toBeVisible();
  await page.getByTestId('reconcile-txn-input').fill(uniqueTxn);
  await page.getByTestId('reconcile-fee-input').fill('30');
  await page.getByTestId('confirm-reconcile-btn').click();

  await expect(page.getByTestId('reconcile-sheet-form')).toBeHidden();
  await expect(page.getByTestId('recent-intent-' + bqrIntentId)).toBeVisible();
  await expect(page.getByTestId('recent-intent-' + bqrIntentId)).toContainText(uniqueTxn);
  // Single-reconcile guard: reconciled intent is removed from pending queue and has no reconcile button
  await expect(page.getByTestId(`reconcile-btn-${bqrIntentId}`)).toHaveCount(0);

  // Verify gross income (200,000) + separate GATEWAY_FEE expense (3,000) in DB
  const entries = await rows(
    'SELECT type, amount, idempotency_key FROM journal_entries WHERE tenant_id = ? AND idempotency_key IN (?, ?)',
    [tenantId, `pi:${bqrIntentId}`, `pi-fee:${bqrIntentId}`],
  );
  expect(entries).toHaveLength(2);
  const inc = entries.find((e) => e.idempotency_key === `pi:${bqrIntentId}`);
  const fee = entries.find((e) => e.idempotency_key === `pi-fee:${bqrIntentId}`);
  expect(Number(inc?.amount)).toBe(200_000);
  expect(inc?.type).toBe('income');
  expect(Number(fee?.amount)).toBe(3_000);
  expect(fee?.type).toBe('expense');

  // 6. Submit a second Bangla QR pending payment and verify duplicate TrxID is blocked, then reject it
  await page.getByTestId('provider-toggle-bangla_qr').click();
  await page.getByTestId('manual-amount-input').fill('500');
  await page.getByTestId('manual-reference-input').fill(`QR-DUP-${tag}`);
  await page.getByTestId('submit-manual-payment-btn').click();
  await expect(page.getByTestId('pending-queue-count')).toHaveText('1');

  const [dupIntent] = await rows(
    "SELECT id FROM payment_intents WHERE tenant_id = ? AND status = 'pending'",
    [tenantId],
  );
  const dupIntentId = String(dupIntent!.id);

  await page.getByTestId(`reconcile-btn-${dupIntentId}`).click();
  await page.getByTestId('reconcile-txn-input').fill(uniqueTxn);
  await page.getByTestId('confirm-reconcile-btn').click();
  await expect(page.getByTestId('reconcile-sheet-error')).toBeVisible();
  await page.getByTestId('bottom-sheet-close').click();

  // Reject the second pending payment
  await page.getByTestId(`reject-btn-${dupIntentId}`).click();
  await expect(page.getByTestId('reject-sheet-form')).toBeVisible();
  await page.getByTestId('reject-reason-input').fill('ডুপ্লিকেট বা ভুয়া রেফারেন্স');
  await page.getByTestId('confirm-reject-btn').click();

  await expect(page.getByTestId('reject-sheet-form')).toBeHidden();
  await expect(page.getByTestId('recent-intent-' + dupIntentId)).toContainText('ডুপ্লিকেট বা ভুয়া রেফারেন্স');

  // 7. Submit a Bank Transfer pending payment with a small compressed slip upload
  await page.getByTestId('provider-toggle-bank').click();
  await page.getByTestId('manual-pm-select').selectOption(bankPmId);
  await page.getByTestId('manual-amount-input').fill('1500');
  await page.getByTestId('manual-bank-name-input').fill('সোনালী ব্যাংক');
  await page.getByTestId('manual-reference-input').fill(`SLIP-${tag}`);

  const tinyPngBase64 = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 120;
    c.height = 80;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#065f46';
    ctx.fillRect(0, 0, 120, 80);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]!);
    return btoa(bin);
  });
  await page.getByTestId('upload-file-input').setInputFiles({
    name: 'bank-slip.png',
    mimeType: 'image/png',
    buffer: Buffer.from(tinyPngBase64, 'base64'),
  });
  await expect(page.getByTestId('upload-preview-list')).toBeVisible();

  await page.getByTestId('submit-manual-payment-btn').click();
  await expect(page.getByTestId('pending-queue-count')).toHaveText('1');

  const [bankIntent] = await rows(
    "SELECT id FROM payment_intents WHERE tenant_id = ? AND provider = 'bank' AND status = 'pending'",
    [tenantId],
  );
  const bankIntentId = String(bankIntent!.id);
  await expect(page.getByTestId(`view-slip-btn-${bankIntentId}`)).toBeVisible();

  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll after interactions').toBeLessThanOrEqual(vw);
  expect(await violations()).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

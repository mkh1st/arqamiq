import { createCipheriv, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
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

function encryptE2eBkashConfig(payload: Record<string, unknown>): string {
  const key = Buffer.alloc(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function dhakaMonth(): string {
  const parts: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date())) {
    parts[p.type] = p.value;
  }
  return `${parts.year}-${parts.month}`;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function startMockBkashServer() {
  const runTag = rnd(6);
  let seq = 0;
  const records = new Map<string, { callbackURL: string; amount: string; executed: number }>();

  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'POST' && reqUrl.pathname === '/tokenized/checkout/token/grant') {
      sendJson(res, 200, { id_token: 'mock-id-token' });
      return;
    }
    if (req.method === 'POST' && reqUrl.pathname === '/tokenized/checkout/create') {
      const body = await readJsonBody(req);
      seq += 1;
      const paymentID = `MOCKPAY-${runTag}-${seq}`;
      const callbackURL = String(body.callbackURL ?? '');
      const amount = String(body.amount ?? '0.00');
      records.set(paymentID, { callbackURL, amount, executed: 0 });
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      sendJson(res, 200, {
        paymentID,
        bkashURL: `http://127.0.0.1:${port}/mock-checkout?paymentID=${encodeURIComponent(paymentID)}`,
        transactionStatus: 'Initiated',
      });
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/mock-checkout') {
      const paymentID = reqUrl.searchParams.get('paymentID') ?? '';
      const rec = records.get(paymentID);
      if (!rec) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const target = new URL(rec.callbackURL);
      target.searchParams.set('paymentID', paymentID);
      target.searchParams.set('status', 'success');
      res.writeHead(302, { Location: target.toString() });
      res.end();
      return;
    }
    if (req.method === 'POST' && reqUrl.pathname === '/tokenized/checkout/execute') {
      const body = await readJsonBody(req);
      const paymentID = String(body.paymentID ?? '');
      const rec = records.get(paymentID);
      if (!rec) {
        sendJson(res, 404, { statusCode: '2030', statusMessage: 'Not found' });
        return;
      }
      rec.executed += 1;
      sendJson(res, 200, {
        paymentID,
        trxID: `TRX-${paymentID}`,
        transactionStatus: 'Completed',
        amount: rec.amount,
        feeAmount: '10.00',
        currency: 'BDT',
      });
      return;
    }
    if (req.method === 'POST' && reqUrl.pathname === '/tokenized/checkout/payment/status') {
      const body = await readJsonBody(req);
      const paymentID = String(body.paymentID ?? '');
      const rec = records.get(paymentID);
      if (!rec) {
        sendJson(res, 404, { statusCode: '2030', statusMessage: 'Not found' });
        return;
      }
      sendJson(res, 200, {
        paymentID,
        trxID: `TRX-${paymentID}`,
        transactionStatus: 'Completed',
        amount: rec.amount,
        feeAmount: '10.00',
        currency: 'BDT',
      });
      return;
    }
    res.writeHead(404);
    res.end('Unknown route');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    getExecutedCount: (paymentID: string) => records.get(paymentID)?.executed ?? 0,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('donor bKash checkout behind activation, return receipt posting, and locked-period operator recovery across 360/375/1280px', async ({
  page,
  browser,
}) => {
  const mockBkash = await startMockBkashServer();
  const vw = page.viewportSize()!.width;
  const donorCtx = await browser.newContext({ viewport: page.viewportSize()! });
  const donorPage = await donorCtx.newPage();

  const donorIp = `192.0.2.${1 + Math.floor(Math.random() * 250)}`;
  await donorPage.route('**/*', (route) =>
    route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': donorIp } }),
  );

  const adminViolations = await watchViolations(page);
  const donorViolations = await watchViolations(donorPage);
  const adminConsoleErrors: string[] = [];
  const donorConsoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') adminConsoleErrors.push(msg.text());
  });
  donorPage.on('console', (msg) => {
    if (msg.type() === 'error') donorConsoleErrors.push(msg.text());
  });

  try {
    // 1. Sign up admin & create institution
    const adminMobile = mobile();
    await page.goto('/bn/signup');
    await page.locator('input[name=name]').fill('বিকাশ চেকআউট অ্যাডমিন');
    await page.locator('input[name=identifier]').fill(adminMobile);
    await page.locator('input[name=password]').fill(PW);
    await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
    await expect(page).toHaveURL(/\/bn\/institution\/new$/);

    const tag = rnd(6);
    await page.locator('input[name=name]').fill(`bKash Flow Org ${tag}`);
    await page.locator('input[name=nameBn]').fill(`বিকাশ প্রতিষ্ঠান ${tag}`);
    await page.locator('input[name=address]').fill('ঢাকা');
    await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
    await expect(page).toHaveURL(/\/bn\/t\/bkash-flow-org/);

    const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
    const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
    const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(adminMobile)]);
    const tenantId = String(ten!.id);
    const adminUserId = String(usr!.id);

    // 2. Create donor with PIN via UI
    await page.goto(`/bn/t/${slug}/donors`);
    await page.getByTestId('add-donor-btn').click();
    await page.getByTestId('donor-form-name').fill('Md. Tareq');
    await page.getByTestId('donor-form-nameBn').fill('মোঃ তারেক');
    await page.getByTestId('donor-form-submit').click();
    await expect(page.getByTestId('donor-pin-sheet')).toBeVisible();
    const donorCode = (await page.getByTestId('donor-pin-code').innerText()).trim();
    const donorPin = (await page.getByTestId('donor-pin-value').innerText()).trim();
    await page.getByTestId('donor-pin-done-btn').click();

    // 3. Seed bKash payment method with mock baseUrl and checkoutEnabled=false
    const bkashPmId = `pm-bkash-flow-${tag}`;
    const encryptedCfg = encryptE2eBkashConfig({
      appKey: 'e2e-app-key',
      appSecret: 'e2e-app-secret',
      username: 'e2e-user',
      password: 'e2e-password',
      sandbox: true,
      checkoutEnabled: false,
      baseUrl: mockBkash.baseUrl,
    });
    await run(async (c) => {
      await c.execute({
        sql: 'INSERT INTO payment_methods (id,tenant_id,type,label,account_number,config_encrypted,is_active,created_at) VALUES (?,?,?,?,?,?,1,?)',
        args: [bkashPmId, tenantId, 'bkash', 'bKash Merchant E2E', '01711223344', encryptedCfg, Date.now()] as never,
      });
    });

    // 4. Donor logs in while checkoutEnabled=false -> checkout form must NOT be visible
    await donorPage.goto(`/bn/d/login?org=${slug}`);
    await donorPage.getByTestId('donor-login-code').fill(donorCode);
    await donorPage.getByTestId('donor-login-pin').fill(donorPin);
    await donorPage.getByTestId('donor-login-submit').click();
    await expect(donorPage).toHaveURL(/\/bn\/d$/);
    await expect(donorPage.getByTestId('donor-bkash-checkout')).toHaveCount(0);

    // 5. Admin activates donor bKash checkout in Settings -> Payment Methods
    await page.goto(`/bn/t/${slug}/settings`);
    await page.getByTestId('settings-tab-paymentMethods').click();
    await page.getByTestId(`edit-pm-${bkashPmId}`).click();
    const enableBox = page.locator('input[name=bkashCheckoutEnabled]');
    await expect(enableBox).toBeEnabled();
    await enableBox.check();
    await page.getByTestId('pm-save-btn').click();
    await expect(page.getByTestId(`pm-bkash-checkout-badge-${bkashPmId}`)).toBeVisible();

    // 6. Donor reloads /bn/d, completes ৳500 bKash checkout, receives receipt
    await donorPage.reload();
    await expect(donorPage.getByTestId('donor-bkash-checkout')).toBeVisible();
    expect(
      await donorPage.evaluate(() => document.documentElement.scrollWidth),
      'no horizontal scroll on donor portal',
    ).toBeLessThanOrEqual(vw);
    const payBtnBox = (await donorPage.getByTestId('donor-bkash-submit').boundingBox())!;
    expect(payBtnBox.height, 'donor bKash submit button height >= 44').toBeGreaterThanOrEqual(44);

    await donorPage.getByTestId('donor-bkash-amount-input').fill('500');
    await donorPage.getByTestId('donor-bkash-submit').click();

    await expect(donorPage).toHaveURL(/\/bn\/d\/bkash\/return/);
    await expect(donorPage.getByTestId('donor-bkash-return-status')).toHaveAttribute('data-outcome', 'paid');
    await expect(donorPage.getByTestId('donor-bkash-return-receipt')).toBeVisible();
    expect(
      await donorPage.evaluate(() => document.documentElement.scrollWidth),
      'no horizontal scroll on return page',
    ).toBeLessThanOrEqual(vw);

    const [firstIntent] = await rows(
      "SELECT id, status, provider_ref, provider_txn_id FROM payment_intents WHERE tenant_id = ? AND provider = 'bkash' ORDER BY created_at DESC LIMIT 1",
      [tenantId],
    );
    const firstIntentId = String(firstIntent!.id);
    expect(firstIntent?.status).toBe('paid');
    expect(firstIntent?.provider_txn_id).toBe(`TRX-${String(firstIntent!.provider_ref)}`);

    const firstEntries = await rows(
      'SELECT type, amount, idempotency_key FROM journal_entries WHERE tenant_id = ? AND idempotency_key IN (?, ?)',
      [tenantId, `pi:${firstIntentId}`, `pi-fee:${firstIntentId}`],
    );
    expect(firstEntries).toHaveLength(2);
    expect(Number(firstEntries.find((e) => e.idempotency_key === `pi:${firstIntentId}`)?.amount)).toBe(50_000);
    expect(Number(firstEntries.find((e) => e.idempotency_key === `pi-fee:${firstIntentId}`)?.amount)).toBe(1_000);

    // 7. Lock current Dhaka month -> donor pays ৳300 -> return page shows recovery -> unlock -> operator recovers
    const ym = dhakaMonth();
    await run(async (c) => {
      await c.execute({
        sql: 'INSERT INTO period_locks (tenant_id,period,locked_by,locked_at) VALUES (?,?,?,?)',
        args: [tenantId, ym, adminUserId, Date.now()] as never,
      });
    });

    await donorPage.getByTestId('donor-bkash-return-back').click();
    await expect(donorPage).toHaveURL(/\/bn\/d$/);
    await donorPage.getByTestId('donor-bkash-amount-input').fill('300');
    await donorPage.getByTestId('donor-bkash-submit').click();

    await expect(donorPage).toHaveURL(/\/bn\/d\/bkash\/return/);
    await expect(donorPage.getByTestId('donor-bkash-return-status')).toHaveAttribute('data-outcome', 'recovery');

    const [recIntent] = await rows(
      "SELECT id, status, provider_ref, provider_txn_id, entry_id FROM payment_intents WHERE tenant_id = ? AND provider = 'bkash' AND id <> ? ORDER BY created_at DESC LIMIT 1",
      [tenantId, firstIntentId],
    );
    const recIntentId = String(recIntent!.id);
    const recPaymentId = String(recIntent!.provider_ref);
    expect(recIntent?.status).toBe('pending');
    expect(recIntent?.entry_id).toBeNull();
    expect(recIntent?.provider_txn_id).toBe(`TRX-${recPaymentId}`);
    await expect(donorPage.getByTestId('donor-bkash-return-status')).toContainText(`TRX-${recPaymentId}`);
    expect(mockBkash.getExecutedCount(recPaymentId)).toBe(1);

    const recEntriesBefore = await rows(
      'SELECT id FROM journal_entries WHERE tenant_id = ? AND idempotency_key = ?',
      [tenantId, `pi:${recIntentId}`],
    );
    expect(recEntriesBefore).toHaveLength(0);

    // Unlock month and retry from staff payments workspace
    await run(async (c) => {
      await c.execute({
        sql: 'DELETE FROM period_locks WHERE tenant_id = ? AND period = ?',
        args: [tenantId, ym] as never,
      });
    });

    await page.goto(`/bn/t/${slug}/payments`);
    await expect(page.getByTestId(`bkash-confirmed-notice-${recIntentId}`)).toContainText(`TRX-${recPaymentId}`);
    const retryBtn = page.getByTestId(`retry-bkash-btn-${recIntentId}`);
    const retryBox = (await retryBtn.boundingBox())!;
    expect(retryBox.height, 'retry bKash button height >= 44').toBeGreaterThanOrEqual(44);
    await retryBtn.click();

    await expect(page.getByTestId(`recent-intent-${recIntentId}`)).toBeVisible();
    await expect(page.getByTestId(`retry-bkash-btn-${recIntentId}`)).toHaveCount(0);
    expect(mockBkash.getExecutedCount(recPaymentId)).toBe(1);

    const recEntriesAfter = await rows(
      'SELECT type, amount, idempotency_key FROM journal_entries WHERE tenant_id = ? AND idempotency_key IN (?, ?)',
      [tenantId, `pi:${recIntentId}`, `pi-fee:${recIntentId}`],
    );
    expect(recEntriesAfter).toHaveLength(2);
    expect(Number(recEntriesAfter.find((e) => e.idempotency_key === `pi:${recIntentId}`)?.amount)).toBe(30_000);
    expect(Number(recEntriesAfter.find((e) => e.idempotency_key === `pi-fee:${recIntentId}`)?.amount)).toBe(1_000);

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw);
    expect(await adminViolations()).toEqual([]);
    expect(await donorViolations()).toEqual([]);
    expect(adminConsoleErrors).toEqual([]);
    expect(donorConsoleErrors).toEqual([]);
  } finally {
    await donorCtx.close();
    await mockBkash.close();
  }
});

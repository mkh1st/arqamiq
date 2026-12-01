import { readFileSync } from 'node:fs';
import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';

const PW = 'correct horse battery';
const rnd = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
const mobile = () => `01${3 + Math.floor(Math.random() * 7)}${rnd(8)}`;
const e164 = (m: string) => `+880${m.slice(1)}`;

function todayDhakaStr(): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(new Date())) p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day}`;
}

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

async function setupAdminWithEntry(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('এক্সপোর্ট অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Export Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`এক্সপোর্ট প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/export-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  const tenantId = String(ten!.id);
  const userId = String(usr!.id);

  const fRows = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  const hRows = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
  const [pm] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);
  const gfId = String(fRows.find((f) => f.code === 'GF')!.id);
  const donHeadId = String(hRows.find((h) => h.code === 'DONATION')!.id);
  const cashPmId = String(pm!.id);

  const today = todayDhakaStr();
  const fy = Number(today.slice(0, 4));
  const ts = Date.now();
  const sfx = rnd(8);

  await run(async (c) => {
    const ensureAcc = async (fundId: string, type: string, headId: string | null, key: string, name: string) => {
      await c.execute({
        sql: 'INSERT OR IGNORE INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,payment_method_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,0,?)',
        args: [`la-${rnd(10)}`, tenantId, fundId, type, headId, null, key, name, ts] as never,
      });
      const [row] = (
        await c.execute({
          sql: 'SELECT id FROM ledger_accounts WHERE tenant_id = ? AND key = ?',
          args: [tenantId, key] as never,
        })
      ).rows as unknown as { id: string }[];
      return row!.id;
    };

    const gfCash = await ensureAcc(gfId, 'asset_cash', null, `${gfId}:asset_cash:-`, 'GF Cash');
    const gfDon = await ensureAcc(gfId, 'income', donHeadId, `${gfId}:income:${donHeadId}`, 'GF Donation');
    const entryId = `je-exp-${sfx}`;

    await c.execute({
      sql: 'INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,head_id,payment_method_id,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      args: [
        entryId,
        tenantId,
        'income',
        'draft',
        today,
        fy,
        gfId,
        donHeadId,
        cashPmId,
        150_000,
        0,
        `idem-${entryId}`,
        userId,
        userId,
        ts,
      ] as never,
    });
    await c.execute({
      sql: 'INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES (?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?)',
      args: [
        `jl-${entryId}-1`, tenantId, entryId, 1, gfCash, gfId, null, 150_000, 0,
        `jl-${entryId}-2`, tenantId, entryId, 2, gfDon, gfId, donHeadId, 0, 150_000,
      ] as never,
    });
    await c.execute({
      sql: "UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = ?",
      args: [ts, entryId] as never,
    });
  });

  return { slug, tenantId, userId };
}

test('Excel (.xlsx) and lazy Bangla PDF exports work at 360px with zero CSP/console errors and audit rows', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const getCsp = await watchViolations(page);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const info = await setupAdminWithEntry(page);

  const initialResponses: string[] = [];
  const trackInitial = (res: { url: () => string }) => initialResponses.push(res.url());
  page.on('response', trackInitial);

  await page.goto(`/bn/t/${info.slug}/reports`);
  await expect(page.getByTestId('reports-page-title')).toBeVisible();
  await expect(page.getByTestId('export-excel-btn')).toBeVisible();
  await expect(page.getByTestId('export-pdf-btn')).toBeVisible();

  // Touch target size >= 44px on mobile 360px
  const xlsxBox = await page.getByTestId('export-excel-btn').boundingBox();
  const pdfBox = await page.getByTestId('export-pdf-btn').boundingBox();
  expect(xlsxBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(pdfBox?.height ?? 0).toBeGreaterThanOrEqual(44);

  // Lazy-loading proof: neither pdfmake nor NotoSansBengali font nor exceljs loaded before clicking export
  page.off('response', trackInitial);
  expect(initialResponses.some((u) => u.includes('NotoSansBengali'))).toBe(false);
  expect(initialResponses.some((u) => u.toLowerCase().includes('exceljs'))).toBe(false);

  // 1. Excel export -> HTTP 200 + valid PK .xlsx file download
  const [xlsxRes, xlsxDownload] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/reports/export') && r.request().method() === 'GET'),
    page.waitForEvent('download'),
    page.getByTestId('export-excel-btn').click(),
  ]);
  expect(xlsxRes.status()).toBe(200);
  const exportParams = new URL(xlsxRes.url()).searchParams;
  const dateFrom = exportParams.get('dateFrom')!;
  const dateTo = exportParams.get('dateTo')!;
  await expect(page.getByTestId('active-date-range')).toContainText(dateFrom);
  await expect(page.getByTestId('active-date-range')).toContainText(dateTo);
  expect(xlsxRes.headers()['content-type']).toBe(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  expect(xlsxDownload.suggestedFilename()).toBe(`arqamiq-${info.slug}-fund-${dateFrom}_${dateTo}.xlsx`);
  const xlsxPath = await xlsxDownload.path();
  expect(xlsxPath).toBeTruthy();
  const xlsxBytes = readFileSync(xlsxPath!);
  expect(xlsxBytes.subarray(0, 2).toString('utf8')).toBe('PK');

  await page.getByTestId('report-tab-pledge').click();
  await expect(page.getByTestId('report-panel-pledge')).toBeVisible();
  const [pledgeResponse] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/reports/export') && r.url().includes('report=pledge')),
    page.waitForEvent('download'),
    page.getByTestId('export-excel-btn').click(),
  ]);
  expect(pledgeResponse.status()).toBe(200);
  const pledgeAsOf = new URL(pledgeResponse.url()).searchParams.get('pledgeAsOf');
  expect(pledgeAsOf).toBe(todayDhakaStr());

  // 2. Switch to cashbook tab and trigger lazy Bangla PDF export
  await page.getByTestId('report-tab-cashbook').click();
  await expect(page.getByTestId('report-panel-cashbook')).toBeVisible();

  const [fontRes, pdfDownload] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/fonts/NotoSansBengali-Regular.ttf')),
    page.waitForEvent('download'),
    page.getByTestId('export-pdf-btn').click(),
  ]);
  expect(fontRes.status()).toBe(200);
  expect(pdfDownload.suggestedFilename()).toMatch(new RegExp(`^arqamiq-${info.slug}-cashbook-.*\\.pdf$`));
  const pdfPath = await pdfDownload.path();
  expect(pdfPath).toBeTruthy();
  const pdfBytes = readFileSync(pdfPath!);
  expect(pdfBytes.subarray(0, 5).toString('utf8')).toBe('%PDF-');

  // 3. Verify persisted audit rows in DB for both xlsx and pdf exports
  await expect
    .poll(async () => {
      const aRows = await rows(
        "SELECT action, entity_type, entity_id, after FROM audit_logs WHERE tenant_id = ? AND action = 'report.export'",
        [info.tenantId],
      );
      return aRows.length;
    })
    .toBeGreaterThanOrEqual(3);
  const [pledgeAudit] = await rows(
    "SELECT after FROM audit_logs WHERE tenant_id = ? AND action = 'report.export' AND entity_id = 'pledge'",
    [info.tenantId],
  );
  expect(JSON.parse(String(pledgeAudit?.after))).toMatchObject({ format: 'xlsx', pledgeAsOf });

  // 4. Zero CSP violations & zero console/page errors
  expect(await getCsp()).toEqual([]);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

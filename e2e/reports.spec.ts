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
  await page.locator('input[name=name]').fill('রিপোর্ট অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Reports Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`প্রতিবেদন প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/reports-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  const tenantId = String(ten!.id);
  const userId = String(usr!.id);

  const fRows = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  const hRows = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
  const [pm] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);
  let [kgUnit] = await rows("SELECT id FROM goods_units WHERE code = 'kg' AND (tenant_id IS NULL OR tenant_id = ?)", [tenantId]);
  if (!kgUnit) {
    const unitId = `gu-e2e-${rnd(8)}`;
    await run((c) =>
      c.execute({
        sql: 'INSERT INTO goods_units (id, tenant_id, code, name, name_bn) VALUES (?, ?, ?, ?, ?)',
        args: [unitId, tenantId, 'kg', 'Kilogram', 'কেজি'] as never,
      }),
    );
    kgUnit = { id: unitId };
  }

  return {
    slug,
    tenantId,
    userId,
    gfId: String(fRows.find((f) => f.code === 'GF')!.id),
    mfId: String(fRows.find((f) => f.code === 'MF')!.id),
    donHeadId: String(hRows.find((h) => h.code === 'DONATION')!.id),
    salaryHeadId: String(hRows.find((h) => h.code === 'SALARY')!.id),
    cashPmId: String(pm!.id),
    unitKgId: String(kgUnit!.id),
  };
}

async function seedReportDataset(info: Awaited<ReturnType<typeof setupAdmin>>) {
  const today = todayDhakaStr();
  const ym = today.slice(0, 7);
  const fy = Number(today.slice(0, 4));
  const ts = Date.now();
  const sfx = rnd(8);

  await run(async (c) => {
    const ensureAcc = async (fundId: string, type: string, headId: string | null, key: string, name: string) => {
      await c.execute({
        sql: 'INSERT OR IGNORE INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,payment_method_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,0,?)',
        args: [`la-${rnd(10)}`, info.tenantId, fundId, type, headId, null, key, name, ts] as never,
      });
      const [row] = (
        await c.execute({
          sql: 'SELECT id FROM ledger_accounts WHERE tenant_id = ? AND key = ?',
          args: [info.tenantId, key] as never,
        })
      ).rows as unknown as { id: string }[];
      return row!.id;
    };

    const gfCash = await ensureAcc(info.gfId, 'asset_cash', null, `${info.gfId}:asset_cash:-`, 'GF Cash');
    const mfCash = await ensureAcc(info.mfId, 'asset_cash', null, `${info.mfId}:asset_cash:-`, 'MF Cash');
    const gfDon = await ensureAcc(info.gfId, 'income', info.donHeadId, `${info.gfId}:income:${info.donHeadId}`, 'GF Donation');
    const gfSal = await ensureAcc(info.gfId, 'expense', info.salaryHeadId, `${info.gfId}:expense:${info.salaryHeadId}`, 'GF Salary');
    const gfEq = await ensureAcc(info.gfId, 'equity_interfund', null, `${info.gfId}:equity_interfund:-`, 'GF Interfund');
    const mfEq = await ensureAcc(info.mfId, 'equity_interfund', null, `${info.mfId}:equity_interfund:-`, 'MF Interfund');

    const postPair = async (
      entryId: string,
      type: string,
      fundId: string | null,
      headId: string | null,
      pmId: string | null,
      amount: number,
      isInKind: number,
      lines: { accId: string; fId: string; hId: string | null; dr: number; cr: number }[],
      reversesId: string | null = null,
      revReason: string | null = null,
    ) => {
      await c.execute({
        sql: 'INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,head_id,payment_method_id,amount,is_in_kind,reverses_entry_id,reversal_reason,idempotency_key,created_by,actor_user_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        args: [
          entryId,
          info.tenantId,
          type,
          'draft',
          today,
          fy,
          fundId,
          headId,
          pmId,
          amount,
          isInKind,
          reversesId,
          revReason,
          `idem-${entryId}`,
          info.userId,
          info.userId,
          ts,
        ] as never,
      });
      for (const [idx, l] of lines.entries()) {
        await c.execute({
          sql: 'INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES (?,?,?,?,?,?,?,?,?)',
          args: [`jl-${entryId}-${idx + 1}`, info.tenantId, entryId, idx + 1, l.accId, l.fId, l.hId, l.dr, l.cr] as never,
        });
      }
      await c.execute({
        sql: "UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = ?",
        args: [ts, entryId] as never,
      });
    };

    // 1. Active Income ৳1,000
    await postPair(`je-inc-${sfx}`, 'income', info.gfId, info.donHeadId, info.cashPmId, 100_000, 0, [
      { accId: gfCash, fId: info.gfId, hId: null, dr: 100_000, cr: 0 },
      { accId: gfDon, fId: info.gfId, hId: info.donHeadId, dr: 0, cr: 100_000 },
    ]);

    // 2. Reversed pair: Income ৳500 + Reversal ৳500 (hidden when hideReversed=ON, visible when OFF)
    const pairOrigId = `je-pair-o-${sfx}`;
    await postPair(pairOrigId, 'income', info.gfId, info.donHeadId, info.cashPmId, 50_000, 0, [
      { accId: gfCash, fId: info.gfId, hId: null, dr: 50_000, cr: 0 },
      { accId: gfDon, fId: info.gfId, hId: info.donHeadId, dr: 0, cr: 50_000 },
    ]);
    await postPair(
      `je-pair-r-${sfx}`,
      'reversal',
      info.gfId,
      info.donHeadId,
      info.cashPmId,
      50_000,
      0,
      [
        { accId: gfDon, fId: info.gfId, hId: info.donHeadId, dr: 50_000, cr: 0 },
        { accId: gfCash, fId: info.gfId, hId: null, dr: 0, cr: 50_000 },
      ],
      pairOrigId,
      'Duplicate receipt',
    );

    // 3. Expense ৳300
    await postPair(`je-exp-${sfx}`, 'expense', info.gfId, info.salaryHeadId, info.cashPmId, 30_000, 0, [
      { accId: gfSal, fId: info.gfId, hId: info.salaryHeadId, dr: 30_000, cr: 0 },
      { accId: gfCash, fId: info.gfId, hId: null, dr: 0, cr: 30_000 },
    ]);

    // 4. Unvalued 0-line Goods memo receipt
    const goodsEntryId = `je-gds-${sfx}`;
    await postPair(goodsEntryId, 'goods_receipt', info.gfId, info.donHeadId, null, 0, 1, []);
    await c.execute({
      sql: 'INSERT INTO inventory_items (id,tenant_id,fund_id,receipt_entry_id,description,unit_id,quantity_milli,remaining_milli,estimated_value,book_value,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,NULL,0,?,?,?)',
      args: [`ii-${sfx}`, info.tenantId, info.gfId, goodsEntryId, 'দানকৃত চাল', info.unitKgId, 25_000, 25_000, 'received', ts, ts] as never,
    });

    // 5. Posted direct inter-fund transfer GF -> MF ৳200
    const xferId = `ift-${sfx}`;
    const xferEntryId = `je-xfr-${sfx}`;
    await c.execute({
      sql: 'INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,status,requested_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      args: [xferId, info.tenantId, info.gfId, info.mfId, gfCash, mfCash, 20_000, 'মিসকিন সহায়তা', 'pending_approval', info.userId, ts] as never,
    });
    await postPair(xferEntryId, 'transfer', null, null, null, 40_000, 0, [
      { accId: mfCash, fId: info.mfId, hId: null, dr: 20_000, cr: 0 },
      { accId: gfEq, fId: info.gfId, hId: null, dr: 20_000, cr: 0 },
      { accId: gfCash, fId: info.gfId, hId: null, dr: 0, cr: 20_000 },
      { accId: mfEq, fId: info.mfId, hId: null, dr: 0, cr: 20_000 },
    ]);
    await c.execute({
      sql: "UPDATE interfund_transfers SET status = 'posted', approval_mode = 'direct', approved_by = ?, admin_count_at_approval = 1, entry_id = ?, decided_at = ? WHERE id = ?",
      args: [info.userId, xferEntryId, ts, xferId] as never,
    });

    // 6. The current month is due before its pledge period is materialized.
    const donorId = `don-${sfx}`;
    const pledgeId = `plg-${sfx}`;
    await c.execute({
      sql: 'INSERT INTO donors (id,tenant_id,donor_code,name,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      args: [donorId, info.tenantId, `D${rnd(7)}`, 'আব্দুল্লাহ দাতা', info.userId, ts, ts] as never,
    });
    await c.execute({
      sql: 'INSERT INTO pledges (id,tenant_id,donor_id,fund_id,head_id,frequency,amount,start_period,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      args: [pledgeId, info.tenantId, donorId, info.gfId, info.donHeadId, 'monthly', 10_000, ym, 'active', info.userId, ts, ts] as never,
    });
  });

  return { sfx };
}

test('reports page renders all 9 tabs, range switches, hideReversed toggle, and passes mobile/desktop checks', async ({ page }) => {
  const violations = await watchViolations(page);
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  const info = await setupAdmin(page);
  const { sfx } = await seedReportDataset(info);
  const vw = page.viewportSize()!.width;
  const isDesktop = vw >= 1024;

  await page.goto(`/bn/t/${info.slug}`);
  await expect(page.getByTestId('dash-pledge-arrears')).toContainText('১টি বকেয়া');

  await page.goto(`/bn/t/${info.slug}/reports`);
  await expect(page.getByTestId('reports-page-title')).toBeVisible();

  // Touch target >= 44px on report tabs and range pills
  for (const tid of ['report-tab-fund', 'report-tab-cashbook', 'report-tab-pnl', 'report-tab-position', 'range-pill-today', 'range-pill-month']) {
    const box = (await page.getByTestId(tid).boundingBox())!;
    expect(box.height, `${tid} height >= 44`).toBeGreaterThanOrEqual(44);
  }

  // 1. Fund-wise tab (default)
  await expect(page.getByTestId('report-panel-fund')).toBeVisible();
  await expect(page.getByTestId('fund-total-income')).toContainText('৳১,০০০.০০');
  await expect(page.getByTestId('fund-total-expense')).toContainText('৳৩০০.০০');
  await expect(page.getByTestId(isDesktop ? 'report-fund-table' : 'report-fund-mobile')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll on fund').toBeLessThanOrEqual(vw);

  // Switch date range: today -> year -> month
  await page.getByTestId('range-pill-today').click();
  await expect(page.getByTestId('fund-total-income')).toContainText('৳১,০০০.০০');
  await page.getByTestId('range-pill-year').click();
  await expect(page.getByTestId('fund-total-income')).toContainText('৳১,০০০.০০');
  await page.getByTestId('range-pill-month').click();
  await expect(page.getByTestId('fund-total-income')).toContainText('৳১,০০০.০০');

  // 2. Head-wise tab
  await page.getByTestId('report-tab-head').click();
  await expect(page.getByTestId('report-panel-head')).toBeVisible();
  await expect(page.getByTestId('head-total-income')).toContainText('৳১,০০০.০০');
  await expect(page.getByTestId('head-total-expense')).toContainText('৳৩০০.০০');
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll on head').toBeLessThanOrEqual(vw);

  // 3. Cash book tab + hideReversed toggle
  await page.getByTestId('report-tab-cashbook').click();
  await expect(page.getByTestId('report-panel-cashbook')).toBeVisible();
  await expect(page.getByTestId('cashbook-hidden-note')).toBeVisible();
  const rowPrefix = isDesktop ? 'cashbook-table-row-' : 'cashbook-row-';
  await expect(page.getByTestId(`${rowPrefix}je-pair-o-${sfx}`)).toHaveCount(0);
  await expect(page.getByTestId(`${rowPrefix}je-pair-r-${sfx}`)).toHaveCount(0);

  // Toggle hideReversed OFF -> both reversed pair rows become visible
  await page.getByTestId('hide-reversed-toggle').uncheck();
  await expect(page.getByTestId(`${rowPrefix}je-pair-o-${sfx}`)).toBeVisible();
  await expect(page.getByTestId(`${rowPrefix}je-pair-r-${sfx}`)).toBeVisible();
  await page.getByTestId('hide-reversed-toggle').check();
  await expect(page.getByTestId(`${rowPrefix}je-pair-o-${sfx}`)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll on cashbook').toBeLessThanOrEqual(vw);

  // 4. Collector tab
  await page.getByTestId('report-tab-collector').click();
  await expect(page.getByTestId('report-panel-collector')).toBeVisible();
  await expect(page.getByTestId('collector-grand-total')).toContainText('৳১,০০০.০০');
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll on collector').toBeLessThanOrEqual(vw);

  // 5. Pledge tab + year switcher
  await page.getByTestId('report-tab-pledge').click();
  await expect(page.getByTestId('report-panel-pledge')).toBeVisible();
  await expect(page.getByTestId('report-pledge-list')).toContainText('আব্দুল্লাহ দাতা');
  await expect(page.getByTestId('pledge-total-arrears')).toContainText('৳১০০.০০');
  await page.getByTestId('pledge-year-prev').click();
  await expect(page.getByTestId('report-panel-pledge')).toBeVisible();
  await page.getByTestId('pledge-year-next').click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll on pledge').toBeLessThanOrEqual(vw);

  // 6. Goods tab
  await page.getByTestId('report-tab-goods').click();
  await expect(page.getByTestId('report-panel-goods')).toBeVisible();
  await expect(page.getByTestId('report-goods-section')).toContainText('দানকৃত চাল');
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll on goods').toBeLessThanOrEqual(vw);

  // 7. Transfer tab
  await page.getByTestId('report-tab-transfer').click();
  await expect(page.getByTestId('report-panel-transfer')).toBeVisible();
  await expect(page.getByTestId('transfer-posted-amount')).toContainText('৳২০০.০০');
  await expect(page.getByTestId('report-transfer-list')).toContainText('মিসকিন সহায়তা');
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll on transfer').toBeLessThanOrEqual(vw);

  // 8. Profit & Loss tab
  await page.getByTestId('report-tab-pnl').click();
  await expect(page.getByTestId('report-panel-pnl')).toBeVisible();
  await expect(page.getByTestId('pnl-total-income')).toContainText('৳১,০০০.০০');
  await expect(page.getByTestId('pnl-total-expense')).toContainText('৳৩০০.০০');
  await expect(page.getByTestId('pnl-net-surplus')).toContainText('৳৭০০.০০');
  await expect(page.getByTestId(isDesktop ? 'report-pnl-fund-table' : 'report-pnl-fund-mobile')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll on pnl').toBeLessThanOrEqual(vw);

  // 9. Balance Position tab
  await page.getByTestId('report-tab-position').click();
  await expect(page.getByTestId('report-panel-position')).toBeVisible();
  await expect(page.getByTestId('position-net-worth')).toContainText('৳৭০০.০০');
  await expect(page.getByTestId('position-liquid-total')).toContainText('৳৭০০.০০');
  await expect(page.getByTestId('position-reconciled-badge')).toBeVisible();
  await expect(page.getByTestId(isDesktop ? 'report-position-fund-table' : 'report-position-fund-mobile')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll on position').toBeLessThanOrEqual(vw);

  expect(consoleErrors, 'no console errors').toEqual([]);
  expect(await violations(), 'no CSP violations').toEqual([]);
});

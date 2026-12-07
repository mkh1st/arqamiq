import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ulid } from '../src/lib/ulid';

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

async function setupInstitution(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('লেনদেন অ্যাডমিন');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Tx Org ${tag}`);
  await page.locator('input[name=nameBn]').fill(`লেনদেন প্রতিষ্ঠান ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/tx-org/);

  const slug = new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
  const [ten] = await rows('SELECT id, receipt_prefix FROM tenants WHERE slug = ?', [slug]);
  const [usr] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  const tenantId = String(ten!.id);
  const userId = String(usr!.id);

  const fRows = await rows('SELECT id, code FROM funds WHERE tenant_id = ?', [tenantId]);
  const hRows = await rows('SELECT id, code FROM heads WHERE tenant_id = ?', [tenantId]);
  const [pm] = await rows("SELECT id FROM payment_methods WHERE tenant_id = ? AND type = 'cash'", [tenantId]);

  return {
    slug,
    tenantId,
    userId,
    prefix: String(ten!.receipt_prefix),
    gfId: String(fRows.find((f) => f.code === 'GF')!.id),
    mfId: String(fRows.find((f) => f.code === 'MF')!.id),
    donHeadId: String(hRows.find((h) => h.code === 'DONATION')!.id),
    salaryHeadId: String(hRows.find((h) => h.code === 'SALARY')!.id),
    cashId: String(pm!.id),
  };
}

/** Seeds entries as draft -> lines -> posted through SQL triggers for fast >20 pagination E2E coverage. */
async function seedPostedEntries(
  info: Awaited<ReturnType<typeof setupInstitution>>,
  entries: { id: string; type: 'income' | 'expense'; fundId: string; headId: string; amount: number; date: string; createdBy: string; createdAtMs: number; receiptSeq?: number; payerName?: string; slipNumber?: string }[],
) {
  await run(async (c) => {
    const ensureAcc = async (fundId: string, type: string, headId: string | null, key: string, name: string) => {
      await c.execute({
        sql: 'INSERT OR IGNORE INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,payment_method_id,key,name,balance,created_at) VALUES (?,?,?,?,?,?,?,?,0,?)',
        args: [ulid(), info.tenantId, fundId, type, headId, null, key, name, entries[0]!.createdAtMs] as never,
      });
      const [row] = (await c.execute({
        sql: 'SELECT id FROM ledger_accounts WHERE tenant_id = ? AND key = ?',
        args: [info.tenantId, key] as never,
      })).rows as unknown as { id: string }[];
      return row!.id;
    };

    for (const e of entries) {
      const cashKey = `${e.fundId}:asset_cash:-`;
      const headType = e.type;
      const headKey = `${e.fundId}:${headType}:${e.headId}`;
      const cashAccId = await ensureAcc(e.fundId, 'asset_cash', null, cashKey, 'Cash');
      const headAccId = await ensureAcc(e.fundId, headType, e.headId, headKey, headType);

      const fy = Number(e.date.slice(0, 4));
      await c.execute({
        sql: "INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,head_id,payment_method_id,amount,is_in_kind,payer_name,slip_number,idempotency_key,created_by,actor_user_id,created_at) VALUES (?,?,?,'draft',?,?,?,?,?,?,0,?,?,?,?,?,?)",
        args: [e.id, info.tenantId, e.type, e.date, fy, e.fundId, e.headId, info.cashId, e.amount, e.payerName ?? null, e.slipNumber ?? null, `k-${e.id}`, e.createdBy, e.createdBy, e.createdAtMs] as never,
      });
      const drAcc = e.type === 'income' ? cashAccId : headAccId;
      const crAcc = e.type === 'income' ? headAccId : cashAccId;
      await c.execute({
        sql: 'INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES (?,?,?,?,?,?,?,?,?)',
        args: [`l1-${e.id}`, info.tenantId, e.id, 1, drAcc, e.fundId, e.type === 'income' ? null : e.headId, e.amount, 0] as never,
      });
      await c.execute({
        sql: 'INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES (?,?,?,?,?,?,?,?,?)',
        args: [`l2-${e.id}`, info.tenantId, e.id, 2, crAcc, e.fundId, e.type === 'income' ? e.headId : null, 0, e.amount] as never,
      });
      await c.execute({
        sql: "UPDATE journal_entries SET status = 'posted', posted_at = ? WHERE id = ?",
        args: [e.createdAtMs, e.id] as never,
      });
      if (e.receiptSeq) {
        await c.execute({
          sql: 'INSERT INTO receipts (id,tenant_id,entry_id,year,seq,receipt_no,share_token,issued_at) VALUES (?,?,?,?,?,?,?,?)',
          args: [`rc-${e.id}`, info.tenantId, e.id, fy, e.receiptSeq, `${info.prefix}-${String(e.receiptSeq).padStart(6, '0')}`, `tok_${e.id}_${rnd(8)}`, e.createdAtMs] as never,
        });
      }
    }
  });
}

async function watchViolations(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI} (${e.sourceFile}:${e.lineNumber})`),
    );
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

test('paginates >20 rows with load-more, filters cleanly, reverses entry into VOID receipt, and restricts collector to own rows', async ({ page }) => {
  const violations = await watchViolations(page);
  const info = await setupInstitution(page);
  const vw = page.viewportSize()!.width;
  const isDesktop = vw >= 1024;

  // Post 1 real income entry via UI so ledger balance = ৳500 and receipt #1 exists cleanly
  await page.goto(`/bn/t/${info.slug}/entry`);
  await page.getByTestId('head-chip-DONATION').click();
  await page.getByTestId('quick-amount-500').click();
  await page.getByTestId('entry-review-btn').click();
  await page.getByTestId('entry-confirm-btn').click();
  await expect(page.getByTestId('entry-receipt-card')).toBeVisible();

  const [uiEntry] = await rows('SELECT id FROM journal_entries WHERE tenant_id = ?', [info.tenantId]);
  const reversibleId = String(uiEntry!.id);

  // Seed 21 additional entries on 2026-11-26 (total = 22) + 1 in Miskin Fund for filter test
  const baseTs = Date.now() - 100_000;
  const batch = Array.from({ length: 21 }, (_, idx) => ({
    id: `seed-tx-${info.tenantId}-${idx + 1}`,
    type: idx === 0 ? ('expense' as const) : ('income' as const),
    fundId: idx === 1 ? info.mfId : info.gfId,
    headId: idx === 0 ? info.salaryHeadId : info.donHeadId,
    amount: 10_000 + idx * 100,
    date: idx < 2 ? '2026-11-25' : '2026-11-26',
    createdBy: info.userId,
    createdAtMs: baseTs + idx * 10,
    receiptSeq: idx === 0 ? undefined : idx + 2,
    payerName: idx === 1 ? 'MISKIN_DONOR_ROW' : undefined,
    slipNumber: idx === 1 ? 'BK-77' : undefined,
  }));
  await seedPostedEntries(info, batch);
  const attachmentId = ulid();
  const fixture = join('node_modules', '.cache', 'arqamiq-e2e-r2');
  await mkdir(fixture, { recursive: true });
  const imageData = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 48;
    canvas.height = 24;
    return canvas.toDataURL('image/webp').split(',')[1]!;
  });
  const image = Buffer.from(imageData, 'base64');
  const fixturePath = join(fixture, `${attachmentId}.webp`);
  await writeFile(fixturePath, image);
  await rows(
    "INSERT INTO attachments (id,tenant_id,entity_type,entity_id,r2_key,mime,size_bytes,uploaded_by,created_at) VALUES (?,?,'journal_entry',?,?,?,?,?,?)",
    [attachmentId, info.tenantId, batch[1]!.id, `${info.tenantId}/2026/11/${attachmentId}.webp`, 'image/webp', image.length, info.userId, Date.now()],
  );

  await page.goto(`/bn/t/${info.slug}/transactions`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  const rowLocator = isDesktop ? page.getByTestId('tx-table-row') : page.getByTestId('tx-row');
  await expect(rowLocator).toHaveCount(20);
  await expect(page.getByTestId('tx-load-more-btn')).toBeVisible();

  // Reverse the live ৳500 income entry via Reverse BottomSheet
  const revBtn = page.getByTestId(isDesktop ? `tx-table-reverse-btn-${reversibleId}` : `tx-reverse-btn-${reversibleId}`);
  await revBtn.click();
  const sheet = page.getByTestId('bottom-sheet');
  await expect(sheet).toBeVisible();

  // Empty reason rejected cleanly
  await page.getByTestId('reverse-confirm-btn').click();
  await expect(sheet.getByTestId('error-state')).toBeVisible();

  // Submit valid reason -> creates reversal & voids receipt
  await page.getByTestId('reverse-reason-input').fill('ভুল অঙ্ক লেখা হয়েছে');
  await page.getByTestId('reverse-confirm-btn').click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('tx-reverse-success')).toBeVisible();
  await expect(revBtn).toHaveCount(0);

  // Trigger infinite scroll (or click fallback if observer didn't fire yet) to reveal all >= 23 rows
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const loadMoreBtn = page.getByTestId('tx-load-more-btn');
  if (await loadMoreBtn.isVisible()) {
    await loadMoreBtn.click({ timeout: 1_000 }).catch(() => undefined);
  }
  await expect(loadMoreBtn).toHaveCount(0);
  expect(await rowLocator.count()).toBeGreaterThanOrEqual(23);

  // Filter by Fund button -> shows only the 1 seeded MF row with minimal info + "/" receipt/slip
  await page.getByTestId('tx-fund-MF').click();
  await expect(rowLocator).toHaveCount(1);
  const mfRow = rowLocator.first();
  const mfReceiptNo = `${info.prefix}-000003`;
  await expect(mfRow).toContainText(`${mfReceiptNo} / BK-77`);
  await expect(mfRow).not.toContainText('মিসকিন তহবিল');
  await expect(mfRow.getByRole('button', { name: 'সংযুক্তি' })).toHaveCount(0);

  if (!isDesktop) {
    // Mobile row Line 2 stays on a single line (category badge, receipt/slip, reverse button aligned on same y band)
    const badgeBox = (await mfRow.getByText('আয়', { exact: true }).boundingBox())!;
    const receiptBox = (await mfRow.getByTestId('tx-receipt-link').boundingBox())!;
    const mfRevBox = (await mfRow.getByTestId(`tx-reverse-btn-${batch[1]!.id}`).boundingBox())!;
    expect(Math.abs(badgeBox.y + badgeBox.height / 2 - (receiptBox.y + receiptBox.height / 2))).toBeLessThanOrEqual(4);
    expect(Math.abs(receiptBox.y + receiptBox.height / 2 - (mfRevBox.y + mfRevBox.height / 2))).toBeLessThanOrEqual(4);
  }

  // Open Transaction Details popup -> shows fund name, donor/payer, and attachment preview
  await page.getByTestId(isDesktop ? `tx-table-detail-btn-${batch[1]!.id}` : `tx-detail-trigger-${batch[1]!.id}`).click();
  const detailSheet = page.getByTestId('tx-details-sheet');
  await expect(detailSheet).toBeVisible();
  await expect(detailSheet).toContainText('মিসকিন তহবিল');
  await expect(detailSheet).toContainText('MISKIN_DONOR_ROW');
  await expect(detailSheet).toContainText(`${mfReceiptNo} / BK-77`);
  await expect(detailSheet.getByRole('img', { name: 'সংযুক্তি' })).toHaveAttribute('src', new RegExp(`attachmentId=${attachmentId}$`));
  await expect.poll(() => detailSheet.getByRole('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(48);
  await page.getByTestId('bottom-sheet-close').click();
  await rm(fixturePath, { force: true });

  // Type button (Income) + Date range filter (Custom)
  await page.getByTestId('tx-type-income').click();
  await expect(rowLocator).toHaveCount(1);
  await page.getByTestId('tx-range-custom').click();
  await page.getByTestId('filter-from').fill('2026-11-25');
  await page.getByTestId('filter-to').fill('2026-11-25');
  await page.getByTestId('filter-apply-btn').click();
  await expect(page.getByTestId('tx-active-date-range')).toContainText('2026-11-25 — 2026-11-25');
  await expect(rowLocator).toHaveCount(1);

  // Search works alongside active filters
  await page.getByTestId('tx-search').fill('miskin_donor');
  await page.getByTestId('tx-search-submit').click();
  await expect(page).toHaveURL(/q=miskin_donor/);
  await expect(rowLocator).toHaveCount(1);

  // Switch user to a Collector -> sees ONLY own collection and ZERO reverse buttons
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-signout').click();
  await expect(page).toHaveURL(/\/bn\/login$/);

  const collM = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('Collector List');
  await page.locator('input[name=identifier]').fill(collM);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const [collU] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(collM)]);
  const collId = String(collU!.id);
  const memId = ulid();
  await run(async (c) => {
    await c.execute({
      sql: 'INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      args: [memId, info.tenantId, collId, 'collector', 'active', Date.now(), Date.now()] as never,
    });
    await c.execute({
      sql: 'INSERT INTO member_head_scopes (tenant_id,membership_id,head_id) VALUES (?,?,?)',
      args: [info.tenantId, memId, info.donHeadId] as never,
    });
  });

  await seedPostedEntries(info, [
    {
      id: `col-own-${info.tenantId}`,
      type: 'income',
      fundId: info.gfId,
      headId: info.donHeadId,
      amount: 25_000,
      date: '2026-11-27',
      createdBy: collId,
      createdAtMs: Date.now(),
      receiptSeq: 99,
      payerName: 'COLLECTOR_OWN_ROW',
    },
  ]);

  await page.goto(`/bn/t/${info.slug}/transactions`);
  await expect(page.getByTestId('tx-collector-scope-note')).toBeVisible();
  await expect(rowLocator).toHaveCount(1);
  await page.getByTestId(isDesktop ? `tx-table-detail-btn-col-own-${info.tenantId}` : `tx-detail-trigger-col-own-${info.tenantId}`).click();
  await expect(page.getByTestId('tx-details-sheet')).toContainText('COLLECTOR_OWN_ROW');
  await page.getByTestId('bottom-sheet-close').click();
  await expect(page.getByTestId('tx-type-expense')).toHaveCount(0);
  expect(await page.locator('[data-testid*="reverse-btn"]').count()).toBe(0);
  await page.getByTestId('tx-search').fill('MISKIN_DONOR_ROW');
  await page.getByTestId('tx-search-submit').click();
  await expect(rowLocator).toHaveCount(0);

  expect(await violations()).toEqual([]);
});

import path from 'node:path';
import { build } from 'esbuild';
import { expect, test, type Page } from '@playwright/test';

/**
 * The money / date / words libraries run in the user's browser (receipts, entry form), where the ICU
 * data differs from Node's. This bundles the REAL source files and runs them inside real Chrome,
 * under several machine time zones, so formatting and the Dhaka date are proven where they matter.
 */
let bundle = '';
test.beforeAll(async () => {
  const lib = path.resolve('src/lib').replace(/\\/g, '/');
  const out = await build({
    stdin: {
      contents: `export * from '${lib}/money'; export * from '${lib}/date'; export * from '${lib}/bn-words';`,
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    globalName: 'Lib',
    write: false,
  });
  bundle = out.outputFiles[0]!.text;
});

async function load(page: Page) {
  await page.goto('about:blank');
  await page.addScriptTag({ content: bundle });
}

test('money formatting matches in Chrome (Bangla digits, lakh grouping, symbol first)', async ({ page }) => {
  await load(page);
  const r = await page.evaluate(() => {
    const L = (window as unknown as { Lib: Record<string, (...a: unknown[]) => unknown> }).Lib;
    return {
      bn: L.formatTaka!(125050, 'bn'),
      bnLakh: L.formatTaka!(123456700, 'bn'),
      en: L.formatTaka!(125050, 'en'),
      enLakh: L.formatTaka!(123456700, 'en'),
      neg: L.formatTaka!(-30000, 'en'),
      max: L.formatTaka!(Number.MAX_SAFE_INTEGER, 'en'),
      parse: L.toPoisha!('১,২৫০.৫০'),
      parse2: L.toPoisha!('0.29'),
    };
  });
  expect(r).toEqual({
    bn: '৳১,২৫০.৫০',
    bnLakh: '৳১২,৩৪,৫৬৭.০০',
    en: '৳1,250.50',
    enLakh: '৳12,34,567.00',
    neg: '-৳300.00',
    max: '৳9,00,71,99,25,47,409.91',
    parse: 125050,
    parse2: 29,
  });
});

test('round trip holds in Chrome for edge amounts in bn and en', async ({ page }) => {
  await load(page);
  const bad = await page.evaluate(() => {
    const L = (window as unknown as { Lib: Record<string, (...a: unknown[]) => unknown> }).Lib;
    const xs = [0, 1, 5, 99, 100, 101, 125050, 12500000, 123456700, 999999999, 10 ** 12 + 7, Number.MAX_SAFE_INTEGER];
    return xs.filter((x) => (['bn', 'en'] as const).some((l) => L.toPoisha!(L.formatTaka!(x, l)) !== x));
  });
  expect(bad).toEqual([]);
});

test('amount in words matches in Chrome', async ({ page }) => {
  await load(page);
  const r = await page.evaluate(() => {
    const L = (window as unknown as { Lib: Record<string, (...a: unknown[]) => unknown> }).Lib;
    return [L.amountInWords!(12500000, 'bn'), L.amountInWords!(12500000, 'en'), L.amountInWords!(125050, 'bn')];
  });
  expect(r).toEqual([
    'এক লক্ষ পঁচিশ হাজার টাকা মাত্র',
    'One Lakh Twenty-Five Thousand Taka Only',
    'এক হাজার দুইশত পঞ্চাশ টাকা ও পঞ্চাশ পয়সা মাত্র',
  ]);
});

// The business date must not depend on the machine's own time zone.
for (const timezoneId of ['Asia/Dhaka', 'UTC', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
  test(`Dhaka business date is independent of the machine time zone (${timezoneId})`, async ({ browser }) => {
    const ctx = await browser.newContext({ timezoneId });
    const page = await ctx.newPage();
    await load(page);
    const r = await page.evaluate(() => {
      const L = (window as unknown as { Lib: Record<string, (...a: unknown[]) => unknown> }).Lib;
      const at = (h: number, m: number) => new Date(Date.UTC(2026, 10, 20, h, m));
      return [L.toEntryDate!(at(17, 59)), L.toEntryDate!(at(18, 0)), L.toEntryDate!(at(23, 30)), L.toEntryDate!(new Date(Date.UTC(2026, 11, 31, 19, 0)))];
    });
    expect(r).toEqual(['2026-11-20', '2026-11-21', '2026-11-21', '2027-01-01']);
    await ctx.close();
  });
}

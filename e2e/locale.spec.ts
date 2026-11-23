import { expect, test } from '@playwright/test';

test('the root redirects to Bangla even for an English browser (Bangla-first product)', async ({ browser }) => {
  const ctx = await browser.newContext({ locale: 'en-US', extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' } });
  const page = await ctx.newPage();
  await page.goto('/');
  expect(new URL(page.url()).pathname).toBe('/bn');
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await ctx.close();
});

test('the language toggle switches locale and keeps the page', async ({ page }) => {
  await page.goto('/bn');
  const toggle = page.getByRole('link', { name: 'English' });
  await expect(toggle).toBeVisible();
  expect((await toggle.boundingBox())!.height, 'touch target >= 44px').toBeGreaterThanOrEqual(44);
  await toggle.click();
  await expect(page).toHaveURL(/\/en$/);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.getByRole('link', { name: 'বাংলা' }).click();
  await expect(page).toHaveURL(/\/bn$/);
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
});

test('unknown paths and unknown locales give a localized 404', async ({ page }) => {
  let res = await page.goto('/bn/no-such-page');
  expect(res?.status()).toBe(404);
  await expect(page.locator('html')).toHaveAttribute('lang', 'bn');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('পৃষ্ঠাটি খুঁজে পাওয়া যায়নি');

  res = await page.goto('/en/no-such-page');
  expect(res?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');

  res = await page.goto('/fr');
  expect(res?.status(), 'a non-existent locale is not served').toBe(404);
});

// Chrome prints unicode ranges without leading zeros: Bengali "U+980-9FE", Latin "U+0-FF".
const loadedFaces = (page: import('@playwright/test').Page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts]
      .filter((f) => f.status === 'loaded' && !f.family.includes('Fallback'))
      .map((f) => ({ kind: f.unicodeRange.includes('U+980-9FE') ? 'bengali' : f.unicodeRange.includes('U+0-FF,') ? 'latin' : 'other', weight: f.weight }));
  });

test('Bangla page draws Bengali text with the self-hosted Hind Siliguri (all three weights it uses)', async ({ page }) => {
  const requested: string[] = [];
  page.on('response', (r) => r.url().includes('.woff2') && requested.push(r.url()));
  await page.goto('/bn');
  const faces = await loadedFaces(page);
  expect(faces.filter((f) => f.kind === 'bengali').map((f) => f.weight).sort()).toEqual(['400', '500', '600']);
  expect(faces.some((f) => f.kind === 'latin'), 'Latin face too (brand name ArqamiQ)').toBe(true);
  expect(requested.length, 'font files were requested').toBeGreaterThan(0);
  for (const u of requested) expect(new URL(u).origin, 'fonts come from our own origin, not Google').toBe(new URL(page.url()).origin);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain('hindBengali');
});

test('English page downloads Bengali only for the language-toggle label, not for every weight', async ({ page }) => {
  await page.goto('/en');
  const faces = await loadedFaces(page);
  expect(faces.filter((f) => f.kind === 'latin').map((f) => f.weight).sort(), 'Latin weights in use').toEqual(['400', '500', '600']);
  // The "বাংলা" toggle (font-medium, weight 500) is the only Bengali text on /en: the 400 and 600 files must stay unloaded.
  expect(faces.filter((f) => f.kind === 'bengali').map((f) => f.weight)).toEqual(['500']);
});

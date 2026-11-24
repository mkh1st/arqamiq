import { expect, test } from '@playwright/test';

const LOCALES = [
  { code: 'bn', start: 'শুরু করুন', login: 'লগইন', tagline: 'আধুনিক প্রতিষ্ঠানের বুদ্ধিমান হিসাবখাতা' },
  { code: 'en', start: 'Get started', login: 'Log in', tagline: 'Intelligent Ledger for Modern Institutions' },
] as const;

for (const l of LOCALES) {
  test(`[${l.code}] home page renders styled, accessible and without overflow`, async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`/${l.code}`);
    await expect(page).toHaveTitle(/ArqamiQ/);
    await expect(page.locator('html')).toHaveAttribute('lang', l.code);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('ArqamiQ');
    await expect(page.getByText(l.tagline)).toBeVisible();

    const btn = page.getByRole('link', { name: l.start }); // "Get started" is a link to the sign-up page
    await expect(btn).toBeVisible();
    const box = (await btn.boundingBox())!;
    expect(box.height, 'touch target >= 44px').toBeGreaterThanOrEqual(44);
    expect(await btn.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)), 'font >= 16px').toBeGreaterThanOrEqual(16);
    // Tailwind really applied (a dark filled button, not an unstyled link)
    expect(await btn.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    await expect(btn).toHaveAttribute('href', `/${l.code}/signup`);
    await expect(page.getByRole('link', { name: l.login })).toHaveAttribute('href', `/${l.code}/login`);

    const vw = page.viewportSize()!.width;
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);
    expect(box.x, 'left gutter >= 16px').toBeGreaterThanOrEqual(16);
    expect(vw - (box.x + box.width), 'right gutter >= 16px').toBeGreaterThanOrEqual(16);
    expect(errors, 'no console errors').toEqual([]);
  });
}

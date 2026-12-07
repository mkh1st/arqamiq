import { expect, test, type Page } from '@playwright/test';

const PW = 'correct horse battery';
const rnd = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
const mobile = () => `01${3 + Math.floor(Math.random() * 7)}${rnd(8)}`;

test.beforeEach(async ({ page }) => {
  const ip = `192.0.2.${1 + Math.floor(Math.random() * 250)}`;
  await page.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip + '' } }));
});

async function signUpAndCreate(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('শেল ব্যবহারকারী');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Shell Test ${tag}`);
  await page.locator('input[name=nameBn]').fill(`শেল টেস্ট ${tag}`);
  await page.locator('input[name=address]').fill('ঢাকা');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/shell-test/);
  return new URL(page.url()).pathname.replace(/^\/bn\/t\//, '');
}

async function watchViolations(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

test('AppShell responsive nav: BottomNav (<1024px) & sidebar (>=1024px), Money + brand tokens, BottomSheet More menu & zero CSP violations', async ({ page }) => {
  const violations = await watchViolations(page);
  const slug = await signUpAndCreate(page);
  const vw = page.viewportSize()!.width;
  const isDesktop = vw >= 1024;

  // Outside tenant workspace -> no BottomNav/sidebar
  await page.goto('/bn/me');
  await expect(page.getByTestId('bottom-nav')).toHaveCount(0);
  await expect(page.getByTestId('desktop-sidebar')).toHaveCount(0);
  await expect(page.getByTestId('me-brand-mark')).toBeVisible();
  await expect.poll(() => page.getByTestId('me-brand-mark').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await page.getByTestId('me-edit-profile').click();
  await page.getByTestId('me-edit-name').fill('আপডেট করা নাম');
  await page.getByTestId('me-save-profile').click();
  await expect(page.getByTestId('me-name')).toHaveText('আপডেট করা নাম');
  await page.reload();
  await expect(page.getByTestId('me-name')).toHaveText('আপডেট করা নাম');

  // Inside tenant workspace -> responsive nav + brand button + Money balance
  await page.goto(`/bn/t/${slug}`);
  await expect(page.getByTestId('shell-brand-mark')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll').toBeLessThanOrEqual(vw);

  // Brand colour from concept-logo.jpg (#134e35 = rgb(19, 78, 53)) applied to primary CTA
  const ctaBg = await page.getByTestId('dash-new-entry-link').evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(ctaBg).toBe('rgb(19, 78, 53)');
  const ctaBox = (await page.getByTestId('dash-new-entry-link').boundingBox())!;
  expect(ctaBox.height).toBeGreaterThanOrEqual(44);

  // Fund balances render with Bangla digits and tabular-nums
  const moneyEl = page.getByTestId('money-value').first();
  await expect(moneyEl).toHaveText('৳০.০০');
  expect(await moneyEl.evaluate((el) => getComputedStyle(el).fontVariantNumeric)).toContain('tabular-nums');

  if (isDesktop) {
    await expect(page.getByTestId('desktop-sidebar')).toBeVisible();
    await expect(page.getByTestId('bottom-nav')).toBeHidden();
    await expect(page.getByTestId('side-home')).toHaveAttribute('aria-current', 'page');
    await page.getByTestId('side-transactions').click();
    await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/transactions$`));
  } else {
    await expect(page.getByTestId('bottom-nav')).toBeVisible();
    await expect(page.getByTestId('desktop-sidebar')).toBeHidden();
    await expect(page.getByTestId('nav-home')).toHaveAttribute('aria-current', 'page');

    for (const id of ['nav-home', 'nav-transactions', 'nav-entry', 'nav-reports', 'nav-more']) {
      const b = (await page.getByTestId(id).boundingBox())!;
      expect(b.height, `${id} touch target >= 44px`).toBeGreaterThanOrEqual(44);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(vw);
    }

    // Open "More" BottomSheet -> test keyboard Escape & zero inline style attr (CSP safety) -> reopen & navigate to Uploads
    await page.getByTestId('nav-more').click();
    const sheet = page.getByTestId('bottom-sheet');
    await expect(sheet).toBeVisible();
    const sheetBox = (await sheet.boundingBox())!;
    expect(Math.abs(sheetBox.y + sheetBox.height - page.viewportSize()!.height)).toBeLessThanOrEqual(2);
    await expect(page.getByTestId('more-settings')).toBeInViewport({ ratio: 1 });
    expect(await page.getByTestId('more-settings').evaluate((el) => getComputedStyle(el.closest('ul')!).display)).toBe('grid');
    expect(await sheet.getAttribute('style')).toBeNull();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    const mobileSize = page.viewportSize()!;
    await page.getByTestId('nav-more').click();
    await expect(sheet).toBeVisible();
    await page.setViewportSize({ ...mobileSize, width: 1280 });
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('body')).not.toHaveClass(/overflow-hidden/);
    await page.setViewportSize(mobileSize);

    await page.getByTestId('nav-more').click();
    await expect(sheet).toBeVisible();
    await page.getByTestId('more-settings').click();
    await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/settings$`));
    await expect(sheet).toHaveCount(0);
  }

  expect(await violations(), 'no CSP violations across shell, bottom sheet, and transaction navigation').toEqual([]);
});

test('instant loading skeleton appears immediately on menu click before server responds', async ({ page }) => {
  const slug = await signUpAndCreate(page);
  const vw = page.viewportSize()!.width;
  const isDesktop = vw >= 1024;

  let releaseNav!: () => void;
  const navGate = new Promise<void>((resolve) => {
    releaseNav = resolve;
  });
  let intercepted = false;
  await page.route(`**/t/${slug}/transactions**`, async (route) => {
    if (!intercepted && route.request().headers().rsc === '1') {
      intercepted = true;
      await navGate;
    }
    await route.continue();
  });

  await page.getByTestId(isDesktop ? 'side-transactions' : 'nav-transactions').click();
  await expect(page.getByTestId('instant-nav-bar')).toBeVisible();
  await expect(page.getByTestId('instant-nav-skeleton')).toBeVisible();

  releaseNav();
  await expect(page).toHaveURL(new RegExp(`/bn/t/${slug}/transactions$`));
  await expect(page.getByTestId('tx-page-title')).toBeVisible();
  await expect(page.getByTestId('instant-nav-skeleton')).toHaveCount(0);
});

test('user can change password from /me profile and old password is rejected afterwards', async ({ page }) => {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('পাসওয়ার্ড ব্যবহারকারী');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  await page.goto('/bn/me');
  await page.getByTestId('me-change-password-btn').click();

  // Wrong current password rejected
  await page.getByTestId('me-pw-current').fill('wrong-current-pw');
  await page.getByTestId('me-pw-new').fill('new-secure-pw-99');
  await page.getByTestId('me-pw-confirm').fill('new-secure-pw-99');
  await page.getByTestId('me-pw-save').click();
  await expect(page.getByTestId('me-change-password-status')).toContainText('সঠিক নয়');

  // Correct current password updates successfully
  const nextPw = 'new-secure-pw-99';
  await page.getByTestId('me-pw-current').fill(PW);
  await page.getByTestId('me-pw-new').fill(nextPw);
  await page.getByTestId('me-pw-confirm').fill(nextPw);
  await page.getByTestId('me-pw-save').click();
  await expect(page.getByTestId('me-change-password-status')).toContainText('হালনাগাদ হয়েছে');

  // Sign out and verify old password fails while new password signs in
  await page.getByTestId('shell-trigger').click();
  await page.getByTestId('shell-signout').click();
  await expect(page).toHaveURL(/\/bn\/login$/);

  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'লগইন', exact: true }).click();
  await expect(page.getByTestId('form-alert')).toBeVisible();
  await expect(page).toHaveURL(/\/bn\/login$/);

  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(nextPw);
  await page.getByRole('button', { name: 'লগইন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);
});

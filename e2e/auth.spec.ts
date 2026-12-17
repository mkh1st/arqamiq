import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';

/**
 * T4 journey for P2-S01 on a throw-away database (scripts/e2e-db.ts): signup -> session -> logout -> login,
 * in real Chrome at 360 / 375 / 1280 px, asserting persisted state in the database as well as the page.
 */
const PW = 'correct horse battery';
const rnd = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
const mobile = () => `01${3 + Math.floor(Math.random() * 7)}${rnd(8)}`;
const e164 = (m: string) => `+880${m.slice(1)}`;
const toBangla = (s: string) => s.replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[Number(d)]!);
const db = () => createClient({ url: 'file:./e2e-auth.db' });
const rows = async (sql: string, args: unknown[] = []) => {
  const c = db();
  try {
    await c.execute('PRAGMA busy_timeout = 15000');
    return (await c.execute({ sql, args: args as never })).rows as unknown as Record<string, unknown>[];
  } finally {
    c.close();
  }
};

// Every test comes from its own IP, so the per-IP limits (correctly) never mix tests together.
test.beforeEach(async ({ page }) => {
  const ip = `198.51.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  await page.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }));
});

const T = {
  bn: { signup: 'অ্যাকাউন্ট খুলুন', login: 'লগইন', logout: 'লগআউট', bad: 'মোবাইল/ইমেইল অথবা পাসওয়ার্ড সঠিক নয়', exists: 'আগেই অ্যাকাউন্ট খোলা হয়েছে' },
  en: { signup: 'Create account', login: 'Log in', logout: 'Log out', bad: 'The mobile/email or password is incorrect', exists: 'An account already exists' },
} as const;

const field = (page: Page, name: 'name' | 'identifier' | 'password') => page.locator(`input[name=${name}]`);

async function signUp(page: Page, loc: 'bn' | 'en', name: string, identifier: string, password = PW) {
  await page.goto(`/${loc}/signup`);
  await field(page, 'name').fill(name);
  await field(page, 'identifier').fill(identifier);
  await field(page, 'password').fill(password);
  await page.getByRole('button', { name: T[loc].signup, exact: true }).click();
}

async function watchViolations(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

test('journey (Bangla): sign up with a mobile number, see /me, session persisted, hidden email stays hidden', async ({ page, context }) => {
  const violations = await watchViolations(page);
  const m = mobile();
  await signUp(page, 'bn', 'রহিম উদ্দিন', m);
  await expect(page).toHaveURL(/\/bn\/institution\/new$/); // no institution yet: sign-up lands on the create form
  await page.goto('/bn/me');
  await expect(page.getByTestId('me-name')).toHaveText('রহিম উদ্দিন');
  await expect(page.getByTestId('me-mobile')).toHaveText(e164(m));
  await expect(page.getByTestId('me-email')).toHaveCount(0); // the hidden synthetic address is never shown
  expect(await page.content(), 'synthetic domain never reaches the browser').not.toContain('phone.arqamiq.app');

  // persisted state
  const [u] = await rows('SELECT id, email, mobile, is_super_admin, is_active FROM users WHERE mobile = ?', [e164(m)]);
  expect(u).toMatchObject({ email: `${e164(m)}@phone.arqamiq.app`, mobile: e164(m), is_super_admin: 0, is_active: 1 });
  const [acc] = await rows('SELECT password FROM auth_accounts WHERE user_id = ?', [u!.id]);
  expect(String(acc!.password)).not.toContain(PW);
  expect((await rows('SELECT id FROM sessions WHERE user_id = ?', [u!.id])).length).toBe(1);

  // The session cookie is HttpOnly, SameSite=Lax and lasts 30 days.
  const c = (await context.cookies()).find((x) => x.name === 'aq.session_token')!;
  expect(c, 'session cookie set').toBeTruthy();
  expect(c).toMatchObject({ httpOnly: true, sameSite: 'Lax', secure: false, path: '/' });
  const days = (c.expires - Date.now() / 1000) / 86400;
  expect(days).toBeGreaterThan(29.9);
  expect(days).toBeLessThan(30.1);
  expect(await page.evaluate(() => document.cookie), 'script cannot read the session').not.toContain('session_token');

  expect(await violations(), 'no CSP violations through the whole form flow').toEqual([]);
});

test('logout deletes the session row; the stolen cookie is useless; /me needs a login again', async ({ page, context, browser }) => {
  const m = mobile();
  await signUp(page, 'bn', 'করিম', m);
  await expect(page).toHaveURL(/\/bn\/institution\/new$/); // no institution yet: sign-up lands on the create form
  await page.goto('/bn/me');
  const [u] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  const stolen = (await context.cookies()).filter((c) => c.name.startsWith('aq.'));

  await page.getByRole('button', { name: T.bn.logout, exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/login$/);
  expect((await rows('SELECT id FROM sessions WHERE user_id = ?', [u!.id])).length, 'session row deleted').toBe(0);
  expect((await context.cookies()).find((c) => c.name === 'aq.session_token'), 'cookie cleared in the browser').toBeUndefined();

  await page.goto('/bn/me');
  await expect(page).toHaveURL(/\/bn\/login$/);

  // an attacker replaying the copied cookie in another browser gets nothing
  const attacker = await browser.newContext();
  await attacker.addCookies(stolen);
  const ap = await attacker.newPage();
  await ap.goto('http://localhost:3101/bn/me');
  await expect(ap).toHaveURL(/\/bn\/login$/);
  await attacker.close();
});

test('log in again with the mobile typed another way (+880 and Bangla digits); signed-in users skip /login', async ({ page }) => {
  const m = mobile();
  await signUp(page, 'bn', 'সালমা', m);
  await expect(page).toHaveURL(/\/bn\/institution\/new$/); // wait for the sign-up redirect before navigating away
  await page.goto('/bn/me');
  await page.getByRole('button', { name: T.bn.logout, exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/login$/);

  for (const typed of [e164(m), toBangla(m)]) {
    await page.goto('/bn/login');
    await field(page, 'identifier').fill(typed);
    await field(page, 'password').fill(PW);
    await page.getByRole('button', { name: T.bn.login, exact: true }).click();
    await expect(page).toHaveURL(/\/bn\/institution\/new$/);
    await page.goto('/bn/me');
    await expect(page.getByTestId('me-mobile')).toHaveText(e164(m));
    await page.goto('/bn/login');
    await expect(page, 'already signed in: /login goes to the create form (no institution yet)').toHaveURL(/\/bn\/institution\/new$/);
    await page.goto('/bn/me');
    await page.getByRole('button', { name: T.bn.logout, exact: true }).click();
    await expect(page).toHaveURL(/\/bn\/login$/);
  }
});

test('journey (English): sign up with an email address', async ({ page }) => {
  const email = `Owner${rnd(8)}@Example.com`;
  await signUp(page, 'en', 'Amina Begum', email);
  await expect(page).toHaveURL(/\/en\/institution\/new$/); // no institution yet: sign-up lands on the create form
  await page.goto('/en/me');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByTestId('me-email')).toHaveText(email.toLowerCase());
  await expect(page.getByTestId('me-mobile')).toHaveCount(0);
  expect((await rows('SELECT email, mobile FROM users WHERE email = ?', [email.toLowerCase()]))[0]).toMatchObject({ mobile: null });
});

test('wrong password and unknown account show the SAME generic message; the password never comes back', async ({ page }) => {
  const m = mobile();
  await signUp(page, 'bn', 'ফাতিমা', m);
  await expect(page).toHaveURL(/\/bn\/institution\/new$/); // wait for the sign-up redirect before navigating away
  await page.goto('/bn/me');
  await page.getByRole('button', { name: T.bn.logout, exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/login$/);

  const attempt = async (identifier: string) => {
    await page.goto('/bn/login');
    await field(page, 'identifier').fill(identifier);
    await field(page, 'password').fill('definitely-wrong-password');
    await page.getByRole('button', { name: T.bn.login, exact: true }).click();
    const alert = page.getByTestId('form-alert');
    await expect(alert).toBeVisible();
    return { text: (await alert.textContent())!.trim(), url: page.url(), pw: await field(page, 'password').inputValue(), id: await field(page, 'identifier').inputValue() };
  };
  const wrong = await attempt(m);
  const unknown = await attempt(mobile());
  expect(wrong.text).toContain(T.bn.bad);
  expect(unknown.text, 'identical message: no way to tell if the account exists').toBe(wrong.text);
  expect(wrong.url).toMatch(/\/bn\/login$/);
  expect(wrong.url + unknown.url, 'no password or identifier in the URL').not.toMatch(/password|definitely|01\d{9}/);
  expect(wrong.pw, 'password field is emptied after a failed attempt').toBe('');
  expect(wrong.id, 'identifier is kept so the person need not retype it').toBe(m);
});

test('a duplicate sign-up is refused with a clear message; nothing is created twice', async ({ page }) => {
  const m = mobile();
  await signUp(page, 'en', 'First', m);
  await expect(page).toHaveURL(/\/en\/institution\/new$/); // no institution yet: sign-up lands on the create form
  await page.goto('/en/me');
  await page.getByRole('button', { name: T.en.logout, exact: true }).click();
  await expect(page).toHaveURL(/\/en\/login$/); // wait for the logout redirect, or it lands after the next goto()
  await signUp(page, 'en', 'Second', e164(m));
  await expect(page.getByTestId('form-alert')).toContainText(T.en.exists);
  await expect(page).toHaveURL(/\/en\/signup$/);
  expect((await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)])).length).toBe(1);
});

test('form validation: field errors in the page language, nothing created', async ({ page }) => {
  const unique = `Validation${rnd(8)}`;
  await page.goto('/bn/signup');
  await page.getByRole('button', { name: T.bn.signup, exact: true }).click();
  await expect(page.getByText('এই ঘরটি পূরণ করুন').first()).toBeVisible();
  await expect(page.getByText('সঠিক মোবাইল নম্বর (01XXXXXXXXX) বা ইমেইল দিন')).toBeVisible();
  await expect(field(page, 'identifier')).toHaveAttribute('aria-invalid', 'true');
  await expect(page).toHaveURL(/\/bn\/signup$/);
  // The error state must not break the layout either: long Bangla messages wrap, nothing leaves the screen.
  const vw = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal scroll with errors shown').toBeLessThanOrEqual(vw);
  for (const el of await page.locator('input:not([type=hidden]), button, form p').all()) {
    const box = (await el.boundingBox())!;
    expect(box.x, 'left gutter >= 16px with errors shown').toBeGreaterThanOrEqual(16);
    expect(vw - (box.x + box.width), 'right gutter >= 16px with errors shown').toBeGreaterThanOrEqual(16);
  }

  await field(page, 'name').fill(unique);
  await field(page, 'identifier').fill('12345');
  await field(page, 'password').fill('short');
  await page.getByRole('button', { name: T.bn.signup, exact: true }).click();
  await expect(page.getByText('কমপক্ষে ৮ অক্ষর দিন').first()).toBeVisible();
  expect((await rows('SELECT id FROM users WHERE name = ?', [unique])).length, 'nothing was created').toBe(0);
});

test('brute force: the 6th attempt on an account is refused with a wait time, even with the right password', async ({ page }) => {
  const m = mobile();
  await signUp(page, 'bn', 'লক', m);
  await expect(page).toHaveURL(/\/bn\/institution\/new$/); // wait for the sign-up redirect before navigating away
  await page.goto('/bn/me');
  await page.getByRole('button', { name: T.bn.logout, exact: true }).click();
  await page.goto('/bn/login');
  await field(page, 'identifier').fill(m);
  const results: string[] = [];
  for (let i = 0; i < 5; i++) {
    await field(page, 'password').fill(`wrong-password-${i}`);
    const done = page.waitForResponse((r) => r.request().method() === 'POST');
    await page.getByRole('button', { name: T.bn.login, exact: true }).click();
    await done;
    await expect(page.getByRole('button', { name: T.bn.login, exact: true })).toBeEnabled();
    results.push((await page.getByTestId('form-alert').textContent())!);
  }
  for (const r of results) expect(r).toContain(T.bn.bad);
  await field(page, 'password').fill(PW); // the CORRECT password, but the account is locked
  await page.getByRole('button', { name: T.bn.login, exact: true }).click();
  await expect(page.getByTestId('form-alert')).toContainText('মিনিট পরে আবার চেষ্টা করুন');
  await expect(page).toHaveURL(/\/bn\/login$/);
  expect((await rows('SELECT key, count FROM rate_limits WHERE key LIKE ? AND count >= 6', ['signin:id:%'])).length, 'counter persisted').toBeGreaterThan(0);
});

test('forms are mobile-ready: labelled, big targets, no overflow, password toggle', async ({ page }) => {
  for (const path of ['/bn/signup', '/bn/login', '/en/login']) {
    await page.goto(path);
    const vw = page.viewportSize()!.width;
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path}: no horizontal scroll`).toBeLessThanOrEqual(vw);
    for (const el of await page.locator('input:not([type=hidden])').all()) {
      expect((await el.boundingBox())!.height, `${path}: input >= 44px`).toBeGreaterThanOrEqual(44);
      expect(await el.evaluate((e) => parseFloat(getComputedStyle(e).fontSize)), 'font >= 16px (no iOS zoom)').toBeGreaterThanOrEqual(16);
    }
    for (const b of await page.getByRole('button').all()) {
      const box = (await b.boundingBox())!;
      expect(box.height, `${path}: button height`).toBeGreaterThanOrEqual(44);
      expect(box.width, `${path}: button width`).toBeGreaterThanOrEqual(44);
    }
  }
  await page.goto('/bn/signup');
  await expect(page.getByLabel('আপনার নাম', { exact: true })).toBeVisible();
  await expect(page.getByLabel('মোবাইল নম্বর বা ইমেইল', { exact: true })).toBeVisible();
  await expect(page.getByLabel('পাসওয়ার্ড', { exact: true })).toBeVisible();
  await expect(field(page, 'identifier')).toHaveAttribute('autocomplete', 'username');
  await expect(field(page, 'password')).toHaveAttribute('autocomplete', 'new-password');
  await expect(field(page, 'password')).toHaveAttribute('type', 'password');
  const toggle = page.getByRole('button', { name: 'পাসওয়ার্ড দেখান' });
  await toggle.click();
  await expect(field(page, 'password')).toHaveAttribute('type', 'text');
  await expect(page.getByRole('button', { name: 'পাসওয়ার্ড লুকান' })).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/bn/login');
  await expect(field(page, 'password')).toHaveAttribute('autocomplete', 'current-password');
});

test('the raw HTTP sign-up / sign-in endpoints are closed; the session endpoint answers', async ({ request }) => {
  const body = { email: 'raw@example.com', password: PW, name: 'Raw', isSuperAdmin: true };
  const headers = { origin: 'http://localhost:3101', 'content-type': 'application/json' };
  expect((await request.post('/api/auth/sign-up/email', { data: body, headers })).status()).toBe(404);
  expect((await request.post('/api/auth/sign-in/email', { data: body, headers })).status()).toBe(404);
  expect((await rows("SELECT id FROM users WHERE email = 'raw@example.com'")).length).toBe(0);
  const s = await request.get('/api/auth/get-session');
  expect(s.status()).toBe(200);
  expect(await s.json()).toBeNull();
});

test('/me, /login and /signup are served under the strict CSP with no violations', async ({ page }) => {
  const violations = await watchViolations(page);
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  for (const p of ['/bn/login', '/bn/signup', '/en/login']) {
    const res = await page.goto(p);
    expect(res!.headers()['content-security-policy']).toContain("form-action 'self'");
  }
  expect(await violations()).toEqual([]);
  expect(errors).toEqual([]);
});

test('expired staff session redirects on reload and after going back', async ({ page, context }) => {
  const m = mobile();
  await signUp(page, 'en', 'Session expiry', m);
  await expect(page).toHaveURL(/\/en\/institution\/new$/);
  await page.locator('input[name=name]').fill('Session expiry workspace');
  await page.locator('input[name=nameBn]').fill('পরীক্ষা প্রতিষ্ঠান');
  await page.locator('input[name=mobile]').fill(m);
  await page.locator('input[name=address]').fill('Dhaka');
  await page.locator('form button[type=submit]').click();
  await expect(page).toHaveURL(/\/en\/t\/session-expiry-workspace/);
  const workspace = new URL(page.url()).pathname;
  const sessionCookies = await context.cookies();
  await page.goto(workspace + '/transactions');
  await rows('UPDATE sessions SET expires_at = ? WHERE user_id = (SELECT id FROM users WHERE mobile = ?)', [Date.now() - 1000, e164(m)]);

  const response = await page.reload();
  await expect(page).toHaveURL(/\/en\/login$/);
  expect(response?.status()).toBe(200);
  await expect(field(page, 'password')).toBeVisible();

  await context.addCookies(sessionCookies);
  await page.goBack();
  await page.reload();
  await expect(page).toHaveURL(/\/en\/login$/);
  await expect(field(page, 'password')).toBeVisible();
});

test('Google OAuth UI initiates PKCE authorization, renders localized errors, and supports /me linking', async ({ page }) => {
  const violations = await watchViolations(page);

  for (const path of ['/bn/login', '/en/signup']) {
    await page.goto(path);
    const btn = page.getByTestId('google-oauth-btn');
    await expect(btn).toBeVisible();
    const box = (await btn.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
  }

  // Intercept navigation to accounts.google.com so the test proves the real Better Auth POST + redirect without external network.
  let capturedAuthUrl = '';
  await page.route('https://accounts.google.com/**', async (route) => {
    capturedAuthUrl = route.request().url();
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' });
  });

  await page.goto('/bn/login');
  await page.getByTestId('google-oauth-btn').click();
  await page.waitForURL(/https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth/);
  const authUrl = new URL(capturedAuthUrl);
  expect(authUrl.searchParams.get('client_id')).toBe('e2e-google-client-id');
  expect(authUrl.searchParams.get('redirect_uri')).toBe('http://localhost:3101/api/auth/callback/google');
  expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
  expect(authUrl.searchParams.get('state')).toBeTruthy();

  // Localized OAuth errors on /login (including safe fallback for unknown codes).
  await page.goto('/bn/login?error=account_not_linked');
  await expect(page.getByTestId('oauth-alert')).toContainText('আমার অ্যাকাউন্ট');
  await page.goto('/en/login?error=OAUTH_FORBIDDEN');
  await expect(page.getByTestId('oauth-alert')).toContainText('not available');
  await page.goto('/en/login?error=unexpected_xss_probe');
  await expect(page.getByTestId('oauth-alert')).toContainText('Could not complete Google sign-in');
  await expect(page.getByTestId('oauth-alert')).not.toContainText('unexpected_xss_probe');

  // Signed-in user sees Google connection card on /me and can initiate linking.
  const m = mobile();
  await signUp(page, 'en', 'Link Tester', m);
  await expect(page).toHaveURL(/\/en\/institution\/new$/);
  await page.goto('/en/me');
  await expect(page.getByTestId('connected-google-card')).toBeVisible();
  await expect(page.getByTestId('google-link-status')).toHaveText('Not connected');
  expect(await violations()).toEqual([]);

  capturedAuthUrl = '';
  await page.getByTestId('me-link-google-btn').click();
  await page.waitForURL(/https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth/);
  expect(capturedAuthUrl).toContain('https://accounts.google.com/o/oauth2/v2/auth');
});

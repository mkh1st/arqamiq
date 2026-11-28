import { randomInt, randomUUID } from 'node:crypto';
import { createClient } from '@libsql/client';
import { expect, test } from '@playwright/test';

test('institution feedback is submitted, counted once, and answered by a Super Admin', async ({ page }) => {
  const slug = 'feedback-' + randomUUID().slice(0, 12);
  const username = slug + '@example.com';
  const feedbackUrl = '/en/t/' + slug + '/feedback';
  const ip = `198.51.${randomInt(1, 255)}.${randomInt(1, 255)}`;
  await page.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }));
  await page.goto('/en/signup');
  await page.locator('input[name=name]').fill('Feedback administrator');
  await page.locator('input[name=identifier]').fill(username);
  await page.locator('input[name=password]').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/institution\/new$/);
  await page.locator('input[name=name]').fill(slug);
  await page.locator('input[name=mobile]').fill('01712345678');
  await page.locator('input[name=address]').fill('Mirpur, Dhaka');
  await page.locator('input[name=slug]').fill(slug);
  await page.getByRole('button', { name: 'Create institution', exact: true }).click();
  await expect(page).toHaveURL('/en/t/' + slug);

  const viewport = page.viewportSize()!;
  if (viewport.width < 1024) await page.getByTestId('nav-more').click();
  await page.getByTestId(viewport.width < 1024 ? 'more-feedback' : 'side-feedback').click();
  await expect(page).toHaveURL(feedbackUrl);
  await page.getByLabel('Feedback type').selectOption('review');
  await page.getByLabel('Rating').selectOption('4');
  await page.getByLabel('Title', { exact: true }).fill(slug);
  await page.getByLabel('Details', { exact: true }).fill('The entry form is easy to use.');
  await page.getByRole('button', { name: 'Submit feedback' }).click();
  const item = page.getByRole('article').filter({ hasText: slug });
  await expect(item).toContainText('4 / 5 stars');
  await item.getByRole('button', { name: 'Vote', exact: true }).click();
  await expect(item.getByRole('button', { name: 'Voted' })).toBeDisabled();
  await expect(item).toContainText('1 vote');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

  await page.goto('/en/admin/feedback');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  const db = createClient({ url: 'file:./e2e-auth.db' });
  try {
    await db.execute('PRAGMA busy_timeout = 15000');
    await db.execute({ sql: 'UPDATE users SET is_super_admin = 1 WHERE email = ?', args: [username] });
    await page.goto('/en/admin');
    await page.getByRole('link', { name: 'Feedback', exact: true }).click();
    await expect(page).toHaveURL('/en/admin/feedback');
    const triage = page.getByRole('article').filter({ has: page.getByRole('heading', { name: slug, exact: true }) });
    await triage.getByRole('combobox', { name: 'Status', exact: true }).selectOption('done');
    await triage.getByLabel('Reply', { exact: true }).fill('Thank you for the review.');
    await triage.getByRole('button', { name: 'Save response' }).click();
    await expect(triage.getByText('Response saved.')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    await page.goto(feedbackUrl);
    await expect(item).toContainText('Thank you for the review.');
    await expect(item).toContainText('Done');
    const { rows } = await db.execute({
      sql: 'SELECT (SELECT count(*) FROM feedback_votes v WHERE v.feedback_id = f.id) votes, f.status FROM feedback f WHERE f.title = ?',
      args: [slug],
    });
    expect(rows).toEqual([expect.objectContaining({ votes: 1, status: 'done' })]);
  } finally {
    db.close();
  }
});

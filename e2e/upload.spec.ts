import { createClient } from '@libsql/client';
import { expect, test, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Browser proof for P3-S03 (real Chrome, real production build, throw-away WAL DB):
 * - CSP carries `worker-src 'self' blob:` and R2 `connect-src`
 * - Large (>1 MB) photo compressed in Chrome via blob: Web Worker to <100 KB WebP, zero CSP violations
 * - Presigned PUT to R2 + saveAttachmentAction persists row in SQLite + audit log + signed GET URL
 * - PDF <=300 KB passthrough, PDF >300 KB (<=3 pages) rendered via pdfjs-dist to WebP, >3 pages & encrypted rejected, HEIC rejected
 * - API auth/tenancy/size security checks & 360/375/1280 px layout checks
 */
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
const rows = (sql: string, args: unknown[] = []) => run(async (c) => (await c.execute({ sql, args: args as never })).rows as unknown as Record<string, unknown>[]);

test.beforeEach(async ({ page }) => {
  const ip = `198.51.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
  await page.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': ip } }));
});

async function watchViolations(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

async function createAccountAndInstitution(page: Page) {
  const m = mobile();
  await page.goto('/bn/signup');
  await page.locator('input[name=name]').fill('Upload Tester');
  await page.locator('input[name=identifier]').fill(m);
  await page.locator('input[name=password]').fill(PW);
  await page.getByRole('button', { name: 'অ্যাকাউন্ট খুলুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/institution\/new$/);

  const tag = rnd(6);
  await page.locator('input[name=name]').fill(`Upload Madrasa ${tag}`);
  await page.locator('input[name=address]').fill('Dhaka');
  await page.getByRole('button', { name: 'প্রতিষ্ঠান তৈরি করুন', exact: true }).click();
  await expect(page).toHaveURL(/\/bn\/t\/upload-madrasa/);

  const slug = new URL(page.url()).pathname.split('/').pop()!;
  const [t] = await rows('SELECT id FROM tenants WHERE slug = ?', [slug]);
  const [u] = await rows('SELECT id FROM users WHERE mobile = ?', [e164(m)]);
  return { slug, tenantId: String(t!.id), userId: String(u!.id) };
}

/** Builds a valid PDF 1.4 with exact xref byte offsets (optionally padded with PDF comments or marked /Encrypt). */
function buildPdf({ pageCount, padBytes = 0, encrypted = false }: { pageCount: number; padBytes?: number; encrypted?: boolean }): Buffer {
  const objs: string[] = [];
  const pageRefs: string[] = [];
  let nextId = 3;
  for (let i = 0; i < pageCount; i++) {
    const pad = i === 0 && padBytes > 0 ? `% ${'A'.repeat(padBytes)}\n` : '';
    const stream = `${pad}BT 72 720 Td (Page ${i + 1}) Tj ET`;
    const contentId = nextId++;
    const pageId = nextId++;
    objs[contentId] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
    objs[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentId} 0 R >>`;
    pageRefs.push(`${pageId} 0 R`);
  }
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pageCount} >>`;
  let encryptId: number | null = null;
  if (encrypted) {
    const encId = nextId++;
    objs[encId] = '<< /Filter /Standard /V 1 /R 2 /O (0123456789abcdef0123456789abcdef) /U (0123456789abcdef0123456789abcdef) /P -4 >>';
    encryptId = encId;
  }

  let pdf = '%PDF-1.4\n';
  const realOffsets: number[] = [0];
  for (let id = 1; id < objs.length; id++) {
    realOffsets[id] = Buffer.byteLength(pdf, 'latin1');
    pdf += `${id} 0 obj\n${objs[id]}\nendobj\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objs.length; id++) {
    pdf += `${String(realOffsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length} /Root 1 0 R${encryptId ? ` /Encrypt ${encryptId} 0 R` : ''} >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

test('uploads page passes CSP (worker-src blob:), lazy-loads libs, and meets 360/375/1280 layout rules', async ({ page }) => {
  const violations = await watchViolations(page);
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  const { slug } = await createAccountAndInstitution(page);

  // Dashboard itself must NOT eagerly fetch heavy compression/PDF scripts
  const scriptsBefore = await page.evaluate(() => [...document.scripts].map((s) => s.src));
  expect(scriptsBefore.join(' ')).not.toMatch(/browser-image-compression|pdfjs/);

  const res = await page.goto(`/bn/t/${slug}/uploads`);
  expect(res?.status()).toBe(200);
  const csp = res?.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("worker-src 'self' blob:");
  expect(csp).toContain('https://e2e-only-account.r2.cloudflarestorage.com');

  await expect(page.getByTestId('uploads-empty')).toBeVisible();

  // Viewport geometry check (no horizontal scroll, >=16px gutters, >=44px button height)
  const vp = page.viewportSize()!;
  const layout = await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="upload-pick-btn"]')!.getBoundingClientRect();
    return {
      scrollWidth: document.documentElement.scrollWidth,
      leftGutter: btn.left,
      rightGutter: window.innerWidth - btn.right,
      btnHeight: btn.height,
    };
  });
  expect(layout.scrollWidth).toBeLessThanOrEqual(vp.width);
  expect(layout.leftGutter).toBeGreaterThanOrEqual(16);
  expect(layout.rightGutter).toBeGreaterThanOrEqual(16);
  expect(layout.btnHeight).toBeGreaterThanOrEqual(44);

  expect(await violations()).toEqual([]);
  expect(errors).toEqual([]);
});

test('compresses a >1 MB phone photo in Chrome Web Worker to <100 KB WebP, PUTs to R2, and saves to SQLite', async ({ page }) => {
  const violations = await watchViolations(page);
  const { slug, tenantId } = await createAccountAndInstitution(page);
  await page.goto(`/bn/t/${slug}/uploads`);

  // Generate a realistic >1 MB photo-like PNG inside real Chrome (smooth gradient + voucher shapes + grain strip so PNG > 1 MB and WebP compresses < 100 KB)
  const largePngBase64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 2000;
    canvas.height = 1500;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
    grad.addColorStop(0, '#f5efe6');
    grad.addColorStop(0.5, '#dde7dd');
    grad.addColorStop(1, '#cfd9e8');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#1f2937';
    ctx.lineWidth = 4;
    for (let y = 120; y < 1400; y += 110) {
      ctx.strokeRect(140, y, 1720, 72);
    }
    // Add non-repeating xorshift32 texture in a wide central band so PNG deflate exceeds 1 MB while WebP downsizes < 100 KB
    const band = ctx.getImageData(0, 0, canvas.width, 550);
    let s = 0x12345678;
    for (let i = 0; i < band.data.length; i += 4) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      band.data[i] = (s >>> 0) & 255;
      band.data[i + 1] = (s >>> 8) & 255;
      band.data[i + 2] = (s >>> 16) & 255;
      band.data[i + 3] = 255;
    }
    ctx.putImageData(band, 0, 0);
    const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/png'));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 8192) {
      bin += String.fromCharCode(...buf.subarray(i, i + 8192));
    }
    return btoa(bin);
  });
  const largePngBuf = Buffer.from(largePngBase64, 'base64');
  expect(largePngBuf.length).toBeGreaterThan(1_000_000);

  const capturedPuts: { url: string; contentType: string | undefined; bytes: Buffer }[] = [];
  await page.route('https://e2e-only-account.r2.cloudflarestorage.com/**', async (route) => {
    const req = route.request();
    capturedPuts.push({
      url: req.url(),
      contentType: req.headers()['content-type'],
      bytes: req.postDataBuffer() ?? Buffer.alloc(0),
    });
    await route.fulfill({ status: 200, body: '' });
  });

  await page.getByTestId('upload-file-input').setInputFiles({
    name: 'camera-voucher.png',
    mimeType: 'image/png',
    buffer: largePngBuf,
  });

  await expect(page.getByTestId('attachment-item')).toHaveCount(1);
  expect(capturedPuts).toHaveLength(1);

  const put = capturedPuts[0]!;
  expect(put.contentType).toBe('image/webp');
  expect(put.bytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
  expect(put.bytes.subarray(8, 12).toString('ascii')).toBe('WEBP');
  expect(put.bytes.length).toBeLessThanOrEqual(48 * 1024);

  const signedUrl = new URL(put.url);
  expect(signedUrl.searchParams.get('X-Amz-Expires')).toBe('300');
  expect(signedUrl.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
  expect(signedUrl.pathname).toMatch(new RegExp(`^/arqamiq-e2e/${tenantId}/\\d{4}/\\d{2}/.+\\.webp$`));
  await expect(page.getByTestId('upload-camera-input')).toHaveAttribute('capture', 'environment');

  // Preview <img> rendered from blob: URL with naturalWidth > 0
  const previewImg = page.locator('[data-testid="upload-preview-list"] img').first();
  await expect(previewImg).toBeVisible();
  expect(await previewImg.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);

  // Persisted row in SQLite + audit log
  const savedRows = await rows('SELECT tenant_id, r2_key, mime, size_bytes, width, height FROM attachments WHERE tenant_id = ?', [tenantId]);
  expect(savedRows).toHaveLength(1);
  expect(savedRows[0]).toMatchObject({
    tenant_id: tenantId,
    mime: 'image/webp',
  });
  expect(Number(savedRows[0]!.size_bytes)).toBeLessThan(102_400);
  expect(Number(savedRows[0]!.width)).toBeLessThanOrEqual(1600);
  expect(Number(savedRows[0]!.height)).toBeLessThanOrEqual(1600);
  expect(String(savedRows[0]!.r2_key).startsWith(`${tenantId}/`)).toBe(true);

  const audits = await rows("SELECT action FROM audit_logs WHERE tenant_id = ? AND action = 'attachment.create'", [tenantId]);
  expect(audits).toHaveLength(1);

  const fixture = join('node_modules', '.cache', 'arqamiq-e2e-r2');
  await mkdir(fixture, { recursive: true });
  await writeFile(join(fixture, signedUrl.pathname.split('/').at(-1)!), put.bytes);
  await page.getByRole('button', { name: 'দেখুন' }).click();
  await expect.poll(() => page.getByTestId('saved-attachment-preview').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByTestId('saved-attachment-preview')).toHaveAttribute('src', /^\/api\/upload\/view\?/);

  expect(await violations(), 'no CSP violations during Web Worker compression or blob preview').toEqual([]);
});

test('handles PDF passthrough (<=300 KB), PDF >300 KB (<=3 pages) via pdfjs-dist, rejects >3 pages, encrypted PDF, and HEIC', async ({ page }) => {
  const violations = await watchViolations(page);
  const { slug, tenantId } = await createAccountAndInstitution(page);
  await page.goto(`/bn/t/${slug}/uploads`);

  const uploadedMimes: string[] = [];
  await page.route('https://e2e-only-account.r2.cloudflarestorage.com/**', async (route) => {
    uploadedMimes.push(route.request().headers()['content-type'] ?? '');
    await route.fulfill({ status: 200, body: '' });
  });

  // 1. Undecodable HEIC shows Bangla fallback prompt
  await page.getByTestId('upload-file-input').setInputFiles({
    name: 'photo.heic',
    mimeType: 'image/heic',
    buffer: Buffer.from([1, 2, 3, 4, 5, 6]),
  });
  await expect(page.getByTestId('upload-error')).toHaveText('ছবিটি JPG/PNG হিসেবে দিন');

  // 2. Password-protected PDF rejected
  await page.getByTestId('upload-file-input').setInputFiles({
    name: 'locked.pdf',
    mimeType: 'application/pdf',
    buffer: buildPdf({ pageCount: 1, encrypted: true }),
  });
  await expect(page.getByTestId('upload-error')).toHaveText('পাসওয়ার্ড দেওয়া PDF আপলোড করা যায় না।');

  // 3. >300 KB PDF with 4 pages rejected
  await page.getByTestId('upload-file-input').setInputFiles({
    name: 'four-pages.pdf',
    mimeType: 'application/pdf',
    buffer: buildPdf({ pageCount: 4, padBytes: 320 * 1024 }),
  });
  await expect(page.getByTestId('upload-error')).toContainText('৩ পৃষ্ঠার বেশি');

  // 4. <=300 KB unencrypted PDF passes through as application/pdf
  await page.getByTestId('upload-file-input').setInputFiles({
    name: 'small-slip.pdf',
    mimeType: 'application/pdf',
    buffer: buildPdf({ pageCount: 1 }),
  });
  await expect(page.getByTestId('attachment-item')).toHaveCount(1);
  expect(uploadedMimes).toEqual(['application/pdf']);

  // 5. >300 KB 2-page PDF renders via pdfjs-dist in Chrome to 2 WebP images
  await page.getByTestId('upload-file-input').setInputFiles({
    name: 'bank-stmt.pdf',
    mimeType: 'application/pdf',
    buffer: buildPdf({ pageCount: 2, padBytes: 320 * 1024 }),
  });
  await expect(page.getByTestId('attachment-item')).toHaveCount(3);
  expect(uploadedMimes).toEqual(['application/pdf', 'image/webp', 'image/webp']);

  const dbRows = await rows('SELECT mime, size_bytes FROM attachments WHERE tenant_id = ?', [tenantId]);
  expect(dbRows).toHaveLength(3);
  expect(dbRows.every((r) => Number(r.size_bytes) <= 512_000)).toBe(true);
  expect(await violations()).toEqual([]);
});

test('POST /api/upload/presign enforces auth (401), tenant membership (404), and 500 KB cap (400)', async ({ page, request }) => {
  // Unauthenticated request -> 401
  const unauth = await request.post('/api/upload/presign', {
    data: { slug: 'some-slug', mime: 'image/webp', sizeBytes: 1000 },
  });
  expect(unauth.status()).toBe(401);

  const { slug } = await createAccountAndInstitution(page);

  // Authenticated non-member / nonexistent slug -> 404
  const nonMember = await page.request.post('/api/upload/presign', {
    data: { slug: `other-${rnd(8)}`, mime: 'image/webp', sizeBytes: 1000 },
  });
  expect(nonMember.status()).toBe(404);

  // Over 500 KB -> 400
  const tooBig = await page.request.post('/api/upload/presign', {
    data: { slug, mime: 'image/webp', sizeBytes: 512_001 },
  });
  expect(tooBig.status()).toBe(400);

  // Valid -> 200
  const ok = await page.request.post('/api/upload/presign', {
    data: { slug, mime: 'image/webp', sizeBytes: 50_000 },
  });
  expect(ok.status()).toBe(200);
});

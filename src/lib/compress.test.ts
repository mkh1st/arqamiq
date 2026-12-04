/**
 * Unit tests for client-side compression & PDF preparation (`src/lib/compress.ts`):
 * dynamic-import guarantee (no static bundle bloat), HEIC fallback error,
 * PDF <= 300 KB passthrough, > 300 KB page-count limit (<= 3 pages), password detection,
 * and 500 KB hard cap guard.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  CompressionError,
  MAX_UPLOAD_BYTES,
  PDF_PASSTHROUGH_MAX_BYTES,
  compressImage,
  prepareUploadFiles,
} from './compress';

describe('bundle budget: zero static imports of heavy media libraries', () => {
  it('src/lib/compress.ts never imports browser-image-compression or pdfjs-dist statically', () => {
    const src = readFileSync(path.join(process.cwd(), 'src/lib/compress.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*import\s+[^'"]*from\s+['"](?:browser-image-compression|pdfjs-dist)['"]/m);
    expect(src).toMatch(/import\(['"]browser-image-compression['"]\)/);
    expect(src).toMatch(/import\(['"]pdfjs-dist['"]\)/);
  });
});

describe('compressImage()', () => {
  it('rejects non-image types with INVALID_TYPE', async () => {
    const txt = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    await expect(compressImage(txt)).rejects.toMatchObject({ name: 'CompressionError', code: 'INVALID_TYPE' });
  });

  it('turns an undecodable HEIC file into HEIC_UNSUPPORTED (Bangla fallback prompt)', async () => {
    const heic = new File([new Uint8Array([1, 2, 3, 4])], 'IMG_001.heic', { type: 'image/heic' });
    await expect(
      compressImage(heic, {
        _compress: async () => {
          throw new Error('cannot decode image');
        },
      }),
    ).rejects.toMatchObject({ name: 'CompressionError', code: 'HEIC_UNSUPPORTED' });
  });

  it('passes recommended WebP / EXIF-stripping options and enforces the 500 KB hard cap', async () => {
    const raw = new File([new Uint8Array(200_000)], 'voucher.jpg', { type: 'image/jpeg' });
    const spy = vi.fn(async () => new Blob([new Uint8Array(45_000)], { type: 'image/webp' }));
    const out = await compressImage(raw, {
      _compress: spy,
      _measure: async () => ({ width: 1200, height: 900 }),
    });

    expect(spy).toHaveBeenCalledWith(
      raw,
      expect.objectContaining({
        maxSizeMB: 36 / 1024,
        maxWidthOrHeight: 1280,
        fileType: 'image/webp',
        initialQuality: 0.72,
        useWebWorker: true,
        preserveExif: false,
      }),
    );
    expect(out.mime).toBe('image/webp');
    expect(out.file.name).toBe('voucher.webp');
    expect(out.sizeBytes).toBe(45_000);
    expect(out.width).toBe(1200);
    expect(out.height).toBe(900);

    // Reject if compressed output still exceeds 500 KB DB CHECK
    await expect(
      compressImage(raw, {
        _compress: async () => new Blob([new Uint8Array(MAX_UPLOAD_BYTES + 1)], { type: 'image/webp' }),
      }),
    ).rejects.toMatchObject({ code: 'TOO_LARGE_AFTER_COMPRESSION' });
  });
});

describe('prepareUploadFiles() PDF handling', () => {
  it('uploads unencrypted PDFs <= 300 KB as-is without rendering pages', async () => {
    const smallPdf = new File([new Uint8Array(120_000)], 'bank-slip.pdf', { type: 'application/pdf' });
    const res = await prepareUploadFiles(smallPdf, {
      _inspectPdf: async () => ({ numPages: 1 }),
    });
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      mime: 'application/pdf',
      sizeBytes: 120_000,
      width: null,
      height: null,
    });
  });

  it('keeps a large multi-page payment PDF as one file within the upload cap', async () => {
    const pdf = new File([new Uint8Array(400 * 1024)], 'statement.pdf', { type: 'application/pdf' });
    const render = vi.fn();
    const files = await prepareUploadFiles(pdf, {
      singleDocument: true, _inspectPdf: async () => ({ numPages: 3 }), _renderPdfPages: render,
    });
    expect(files).toHaveLength(1);
    expect(files[0]?.file).toBe(pdf);
    expect(render).not.toHaveBeenCalled();
  });

  it('rejects password-protected PDFs even when <= 300 KB', async () => {
    const locked = new File([new Uint8Array(50_000)], 'secret.pdf', { type: 'application/pdf' });
    await expect(
      prepareUploadFiles(locked, {
        _inspectPdf: async () => {
          throw new CompressionError('PDF_PASSWORD_PROTECTED');
        },
      }),
    ).rejects.toMatchObject({ code: 'PDF_PASSWORD_PROTECTED' });
  });

  it('rejects PDFs > 300 KB that have more than 3 pages', async () => {
    const bigPdf = new File([new Uint8Array(PDF_PASSTHROUGH_MAX_BYTES + 1)], 'statement.pdf', {
      type: 'application/pdf',
    });
    await expect(
      prepareUploadFiles(bigPdf, {
        _inspectPdf: async () => ({ numPages: 4 }),
      }),
    ).rejects.toMatchObject({ code: 'PDF_TOO_MANY_PAGES' });
  });

  it('renders first <= 3 pages of a > 300 KB PDF to WebP images', async () => {
    const bigPdf = new File([new Uint8Array(PDF_PASSTHROUGH_MAX_BYTES + 10_000)], 'statement.pdf', {
      type: 'application/pdf',
    });
    const fakePageBlob = new Blob([new Uint8Array(30_000)], { type: 'image/webp' });
    const res = await prepareUploadFiles(bigPdf, {
      _renderPdfPages: async () => [
        { file: new File([fakePageBlob], 'statement-p1.webp', { type: 'image/webp' }), width: 900, height: 1200 },
        { file: new File([fakePageBlob], 'statement-p2.webp', { type: 'image/webp' }), width: 900, height: 1200 },
      ],
      _compress: async (f) => f,
      _measure: async () => ({ width: 900, height: 1200 }),
    });
    expect(res).toHaveLength(2);
    expect(res.every((r) => r.mime === 'image/webp' && r.sizeBytes <= 102_400)).toBe(true);
  });
});

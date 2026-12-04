/**
 * Client-side image & PDF compression before R2 presigned upload (AGENT_SKILLS §3).
 *
 * `browser-image-compression` and `pdfjs-dist` are ALWAYS loaded via dynamic `import()` inside
 * functions so initial page bundles never carry them.
 */

export const TARGET_IMAGE_BYTES = 36 * 1024;
export const MAX_UPLOAD_BYTES = 512_000; // 500 KB hard DB CHECK (att_size_ck)
export const PDF_PASSTHROUGH_MAX_BYTES = 300 * 1024; // 300 KB
export const MAX_PDF_PAGES = 3;

export type AllowedUploadMime = 'image/webp' | 'image/jpeg' | 'image/png' | 'application/pdf';

export type CompressionErrorCode =
  | 'INVALID_TYPE'
  | 'HEIC_UNSUPPORTED'
  | 'PDF_PASSWORD_PROTECTED'
  | 'PDF_TOO_MANY_PAGES'
  | 'TOO_LARGE_AFTER_COMPRESSION'
  | 'DECODE_FAILED';

export class CompressionError extends Error {
  constructor(
    public readonly code: CompressionErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'CompressionError';
  }
}

export interface PreparedUpload {
  file: File;
  mime: AllowedUploadMime;
  sizeBytes: number;
  width: number | null;
  height: number | null;
}

type CompressFn = (
  file: File,
  options: {
    maxSizeMB: number;
    maxWidthOrHeight: number;
    fileType: string;
    initialQuality: number;
    useWebWorker: boolean;
    preserveExif: boolean;
  },
) => Promise<Blob>;

type MeasureFn = (blob: Blob) => Promise<{ width: number; height: number } | null>;

export interface CompressOptions {
  maxSizeMB?: number;
  maxWidthOrHeight?: number;
  useWebWorker?: boolean;
  /** Test hooks. */
  _compress?: CompressFn;
  _measure?: MeasureFn;
}

export interface PrepareUploadOptions extends CompressOptions {
  singleDocument?: boolean;
  /** Test hooks. */
  _inspectPdf?: (file: File) => Promise<{ numPages: number }>;
  _renderPdfPages?: (file: File) => Promise<{ file: File; width: number; height: number }[]>;
}

const isHeicFile = (file: File) =>
  file.type === 'image/heic' || file.type === 'image/heif' || /\.(heic|heif)$/i.test(file.name);

const isPdfFile = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

const isImageFile = (file: File) => file.type.startsWith('image/') || isHeicFile(file);

function webpFileName(name: string): string {
  const base = name.replace(/\.[^.]+$/, '') || 'upload';
  return `${base}.webp`;
}

async function measureImage(blob: Blob): Promise<{ width: number; height: number } | null> {
  if (typeof createImageBitmap !== 'function') return null;
  try {
    const bmp = await createImageBitmap(blob);
    try {
      return { width: bmp.width, height: bmp.height };
    } finally {
      bmp.close();
    }
  } catch {
    return null;
  }
}

/**
 * Compresses an image file to WebP (36 KiB target, max 1280 px, EXIF/GPS stripped).
 * Rejects undecodable HEIC files with `HEIC_UNSUPPORTED` and > 500 KB outputs with `TOO_LARGE_AFTER_COMPRESSION`.
 */
export async function compressImage(file: File, opts: CompressOptions = {}): Promise<PreparedUpload> {
  const heic = isHeicFile(file);
  if (!isImageFile(file)) {
    throw new CompressionError('INVALID_TYPE');
  }

  const compressFn: CompressFn =
    opts._compress ?? ((await import('browser-image-compression')).default as unknown as CompressFn);

  let blob: Blob;
  try {
    blob = await compressFn(file, {
      maxSizeMB: opts.maxSizeMB ?? TARGET_IMAGE_BYTES / (1024 * 1024),
      maxWidthOrHeight: opts.maxWidthOrHeight ?? 1280,
      fileType: 'image/webp',
      initialQuality: 0.72,
      useWebWorker: opts.useWebWorker ?? true,
      preserveExif: false,
    });
  } catch (err) {
    throw new CompressionError(heic ? 'HEIC_UNSUPPORTED' : 'DECODE_FAILED', err instanceof Error ? err.message : undefined);
  }

  const outFile = new File([blob], webpFileName(file.name), { type: 'image/webp' });
  if (outFile.size <= 0) {
    throw new CompressionError(heic ? 'HEIC_UNSUPPORTED' : 'DECODE_FAILED');
  }
  if (outFile.size > MAX_UPLOAD_BYTES) {
    throw new CompressionError('TOO_LARGE_AFTER_COMPRESSION');
  }

  const dims = await (opts._measure ?? measureImage)(outFile);
  return {
    file: outFile,
    mime: 'image/webp',
    sizeBytes: outFile.size,
    width: dims?.width ?? null,
    height: dims?.height ?? null,
  };
}

/** Compresses an institution logo to WebP <= 50 KB, max 512x512 (AGENT_SKILLS §3). */
export function compressLogo(file: File, opts: Omit<CompressOptions, 'maxSizeMB' | 'maxWidthOrHeight'> = {}) {
  return compressImage(file, { ...opts, maxSizeMB: 0.05, maxWidthOrHeight: 512 });
}

interface PdfDocLike {
  numPages: number;
  getPage(n: number): Promise<{
    getViewport(o: { scale: number }): { width: number; height: number };
    render(o: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number } }): { promise: Promise<void> };
  }>;
  destroy?(): Promise<void>;
}

async function openPdf(file: File): Promise<PdfDocLike> {
  const pdfjs = await import('pdfjs-dist');
  if (typeof window !== 'undefined' && !pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    const task = pdfjs.getDocument({ data: bytes });
    return (await task.promise) as unknown as PdfDocLike;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const name = err instanceof Error ? err.name : '';
    if (name === 'PasswordException' || /password/i.test(msg)) {
      throw new CompressionError('PDF_PASSWORD_PROTECTED');
    }
    throw new CompressionError('DECODE_FAILED', msg);
  }
}

async function renderPdfPagesToWebp(file: File): Promise<{ file: File; width: number; height: number }[]> {
  const doc = await openPdf(file);
  try {
    if (doc.numPages > MAX_PDF_PAGES) {
      throw new CompressionError('PDF_TOO_MANY_PAGES');
    }
    const base = file.name.replace(/\.pdf$/i, '') || 'document';
    const pages: { file: File; width: number; height: number }[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const viewport = page.getViewport({ scale: 1.5 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new CompressionError('DECODE_FAILED');
      await page.render({ canvasContext: ctx, viewport }).promise;

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new CompressionError('DECODE_FAILED'))), 'image/webp', 0.8);
      });
      pages.push({
        file: new File([blob], `${base}-p${i}.webp`, { type: 'image/webp' }),
        width: canvas.width,
        height: canvas.height,
      });
    }
    return pages;
  } finally {
    await doc.destroy?.().catch(() => undefined);
  }
}

/**
 * Prepares any user-picked image or PDF for upload:
 * - Images -> WebP, targeting 36 KiB with EXIF stripped
 * - PDFs <= 300 KB (unencrypted) -> uploaded as-is
 * - PDFs > 300 KB (<= 3 pages) -> each page rendered at 1.5x and compressed to WebP
 */
export async function prepareUploadFiles(file: File, opts: PrepareUploadOptions = {}): Promise<PreparedUpload[]> {
  if (isPdfFile(file)) {
    if (file.size <= 0) throw new CompressionError('DECODE_FAILED');
    if (opts.singleDocument && file.size > MAX_UPLOAD_BYTES) {
      throw new CompressionError('TOO_LARGE_AFTER_COMPRESSION');
    }

    if (opts.singleDocument || file.size <= PDF_PASSTHROUGH_MAX_BYTES) {
      if (opts._inspectPdf) {
        await opts._inspectPdf(file);
      } else {
        const doc = await openPdf(file);
        await doc.destroy?.().catch(() => undefined);
      }
      return [{ file, mime: 'application/pdf', sizeBytes: file.size, width: null, height: null }];
    }

    if (opts._inspectPdf) {
      const { numPages } = await opts._inspectPdf(file);
      if (numPages > MAX_PDF_PAGES) throw new CompressionError('PDF_TOO_MANY_PAGES');
    }

    const rendered = await (opts._renderPdfPages ?? renderPdfPagesToWebp)(file);
    if (rendered.length > MAX_PDF_PAGES) throw new CompressionError('PDF_TOO_MANY_PAGES');

    const out: PreparedUpload[] = [];
    for (const page of rendered) {
      out.push(await compressImage(page.file, opts));
    }
    return out;
  }

  return [await compressImage(file, opts)];
}

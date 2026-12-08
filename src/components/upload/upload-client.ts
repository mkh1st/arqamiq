import type { AllowedUploadMime, CompressionErrorCode } from '@/lib/compress';

export interface UploadedAttachment {
  r2Key: string;
  mime: AllowedUploadMime;
  sizeBytes: number;
  width: number | null;
  height: number | null;
}

export interface PreviewAttachment extends UploadedAttachment {
  previewUrl: string | null;
  fileName: string;
}

export const UPLOAD_ERROR_CODES = [
  'INVALID_TYPE',
  'HEIC_UNSUPPORTED',
  'PDF_PASSWORD_PROTECTED',
  'PDF_TOO_MANY_PAGES',
  'TOO_MANY_FILES',
  'TOO_LARGE_AFTER_COMPRESSION',
  'DECODE_FAILED',
  'UPLOAD_FAILED',
  'PRESIGN_FAILED',
  'FORBIDDEN',
  'TENANT_SUSPENDED',
  'READ_ONLY',
  'INVALID_INPUT',
  'SERVER_ERROR',
] as const;

export type UploadErrorCode = (typeof UPLOAD_ERROR_CODES)[number];

const KNOWN_UPLOAD_ERRORS = new Set<string>(['FORBIDDEN', 'TENANT_SUSPENDED', 'READ_ONLY', 'INVALID_INPUT', 'SERVER_ERROR']);
const COMPRESSION_ERRORS = new Set<CompressionErrorCode>([
  'INVALID_TYPE',
  'HEIC_UNSUPPORTED',
  'PDF_PASSWORD_PROTECTED',
  'PDF_TOO_MANY_PAGES',
  'TOO_LARGE_AFTER_COMPRESSION',
  'DECODE_FAILED',
]);

/**
 * Compresses/splits the picked file and uploads each prepared item directly to R2.
 * Cleans up created object URLs if cancelled, unmounted, or failed.
 */
export async function uploadAttachmentFile(opts: {
  file: File;
  slug: string;
  entryKey?: string;
  expenseEntryKey?: string;
  maxFiles: number;
  existingCount: number;
  isMounted: () => boolean;
  onStageChange: (stage: 'compressing' | 'uploading') => void;
}): Promise<{ ok: true; items: PreviewAttachment[] } | { ok: false; errorCode: UploadErrorCode } | { ok: false; cancelled: true }> {
  const createdPreviews: string[] = [];
  let keepPreviews = false;

  try {
    opts.onStageChange('compressing');
    const { prepareUploadFiles } = await import('@/lib/compress');
    const prepared = await prepareUploadFiles(opts.file, { singleDocument: opts.maxFiles === 1 });
    if (!opts.isMounted()) return { ok: false, cancelled: true };

    if (opts.existingCount + prepared.length > opts.maxFiles) {
      return { ok: false, errorCode: 'TOO_MANY_FILES' };
    }

    opts.onStageChange('uploading');
    const uploaded: PreviewAttachment[] = [];
    for (const part of prepared) {
      const presignRes = await fetch('/api/upload/presign', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          slug: opts.slug,
          mime: part.mime,
          sizeBytes: part.sizeBytes,
          entryKey: opts.entryKey,
          expenseEntryKey: opts.expenseEntryKey,
        }),
      });
      const presignJson = (await presignRes.json().catch(() => null)) as
        | { ok: true; data: { url: string; r2Key: string; headers: Record<string, string> } }
        | { ok: false; code: string }
        | null;

      if (!opts.isMounted()) return { ok: false, cancelled: true };
      if (!presignRes.ok || !presignJson?.ok) {
        const rawCode = presignJson && !presignJson.ok && KNOWN_UPLOAD_ERRORS.has(presignJson.code) ? presignJson.code : 'PRESIGN_FAILED';
        return { ok: false, errorCode: rawCode as UploadErrorCode };
      }

      const putRes = await fetch(presignJson.data.url, {
        method: 'PUT',
        headers: presignJson.data.headers,
        body: part.file,
      });
      if (!opts.isMounted()) return { ok: false, cancelled: true };
      if (!putRes.ok) {
        return { ok: false, errorCode: 'UPLOAD_FAILED' };
      }

      const previewUrl = part.mime.startsWith('image/') ? URL.createObjectURL(part.file) : null;
      if (previewUrl) createdPreviews.push(previewUrl);

      uploaded.push({
        r2Key: presignJson.data.r2Key,
        mime: part.mime,
        sizeBytes: part.sizeBytes,
        width: part.width,
        height: part.height,
        previewUrl,
        fileName: part.file.name,
      });
    }

    keepPreviews = true;
    return { ok: true, items: uploaded };
  } catch (err) {
    if (!opts.isMounted()) return { ok: false, cancelled: true };
    const code = err instanceof Error && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (COMPRESSION_ERRORS.has(code as CompressionErrorCode)) {
      return { ok: false, errorCode: code as UploadErrorCode };
    }
    return { ok: false, errorCode: 'UPLOAD_FAILED' };
  } finally {
    if (!keepPreviews) {
      for (const url of createdPreviews) URL.revokeObjectURL(url);
    }
  }
}

export async function runAttachmentUpload(opts: {
  file: File;
  slug: string;
  entryKey?: string;
  expenseEntryKey?: string;
  maxFiles: number;
  existingCount: number;
  labels: { tooManyFiles: string; errors: Record<UploadErrorCode, string> };
  isMounted: () => boolean;
  onStageChange: (stage: 'idle' | 'compressing' | 'uploading') => void;
  onError: (msg: string | null) => void;
  onUploadingChange?: (uploading: boolean) => void;
  onUploaded?: (items: UploadedAttachment[]) => Promise<void> | void;
  onSuccess: (items: PreviewAttachment[]) => void;
}): Promise<void> {
  opts.onError(null);
  opts.onUploadingChange?.(true);
  opts.onStageChange('compressing');

  try {
    const result = await uploadAttachmentFile({
      file: opts.file,
      slug: opts.slug,
      entryKey: opts.entryKey,
      expenseEntryKey: opts.expenseEntryKey,
      maxFiles: opts.maxFiles,
      existingCount: opts.existingCount,
      isMounted: opts.isMounted,
      onStageChange: opts.onStageChange,
    });
    if (!opts.isMounted()) return;

    if (!result.ok) {
      if ('cancelled' in result) return;
      opts.onError(result.errorCode === 'TOO_MANY_FILES' ? opts.labels.tooManyFiles : opts.labels.errors[result.errorCode]);
      return;
    }

    await opts.onUploaded?.(
      result.items.map(({ r2Key, mime, sizeBytes, width, height }) => ({ r2Key, mime, sizeBytes, width, height })),
    );
    if (!opts.isMounted()) return;
    opts.onSuccess(result.items);
  } catch {
    if (opts.isMounted()) {
      opts.onError(opts.labels.errors.UPLOAD_FAILED);
    }
  } finally {
    if (opts.isMounted()) {
      opts.onStageChange('idle');
      opts.onUploadingChange?.(false);
    }
  }
}

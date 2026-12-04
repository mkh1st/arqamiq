'use client';

import { Camera, FileText, ImagePlus, Loader2, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { AllowedUploadMime } from '@/lib/compress';

export interface UploadedAttachment {
  r2Key: string;
  mime: AllowedUploadMime;
  sizeBytes: number;
  width: number | null;
  height: number | null;
}

interface PreviewItem extends UploadedAttachment {
  previewUrl: string | null;
  fileName: string;
}

interface AttachmentPickerProps {
  slug: string;
  entryKey?: string;
  expenseEntryKey?: string;
  disabled?: boolean;
  maxFiles?: number;
  onUploadingChange?: (uploading: boolean) => void;
  onUploaded?: (items: UploadedAttachment[]) => Promise<void> | void;
  onRemoved?: (r2Key: string) => void;
}

const KNOWN_UPLOAD_ERRORS = new Set(['FORBIDDEN', 'TENANT_SUSPENDED', 'READ_ONLY', 'INVALID_INPUT', 'SERVER_ERROR']);

export function AttachmentPicker({ slug, entryKey, expenseEntryKey, disabled = false, maxFiles = 5, onUploadingChange, onUploaded, onRemoved }: AttachmentPickerProps) {
  const t = useTranslations('uploads');
  const inputId = useId();
  const cameraId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState<'idle' | 'compressing' | 'uploading'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [items, setItems] = useState<PreviewItem[]>([]);

  const itemsRef = useRef<PreviewItem[]>([]);
  const mounted = useRef(false);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const it of itemsRef.current) {
        if (it.previewUrl) URL.revokeObjectURL(it.previewUrl);
      }
    };
  }, []);

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || disabled) return;

    setErrorMsg(null);
    onUploadingChange?.(true);
    setStage('compressing');
    const compression = import('@/lib/compress');
    const createdPreviews: string[] = [];
    let previewsKept = false;

    try {
      const prepared = await (await compression).prepareUploadFiles(file, { singleDocument: maxFiles === 1 });
      if (!mounted.current) return;
      if (items.length + prepared.length > maxFiles) {
        setErrorMsg(t('errors.TOO_MANY_FILES', { max: maxFiles }));
        return;
      }

      setStage('uploading');
      const uploaded: PreviewItem[] = [];
      for (const part of prepared) {
        const presignRes = await fetch('/api/upload/presign', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ slug, mime: part.mime, sizeBytes: part.sizeBytes, entryKey, expenseEntryKey }),
        });
        const presignJson = (await presignRes.json().catch(() => null)) as
          | { ok: true; data: { url: string; r2Key: string; headers: Record<string, string> } }
          | { ok: false; code: string }
          | null;

        if (!mounted.current) return;
        if (!presignRes.ok || !presignJson?.ok) {
          const code = presignJson && !presignJson.ok && KNOWN_UPLOAD_ERRORS.has(presignJson.code) ? presignJson.code : 'PRESIGN_FAILED';
          setErrorMsg(t(`errors.${code}`));
          return;
        }

        const putRes = await fetch(presignJson.data.url, {
          method: 'PUT',
          headers: presignJson.data.headers,
          body: part.file,
        });
        if (!mounted.current) return;
        if (!putRes.ok) {
          setErrorMsg(t('errors.UPLOAD_FAILED'));
          return;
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

      await onUploaded?.(
        uploaded.map(({ r2Key, mime, sizeBytes, width, height }) => ({ r2Key, mime, sizeBytes, width, height })),
      );
      if (!mounted.current) return;
      setItems((prev) => [...prev, ...uploaded]);
      previewsKept = true;
    } catch (err) {
      if (!mounted.current) return;
      const uploader = await compression.catch(() => null);
      if (!mounted.current) return;
      if (uploader && err instanceof uploader.CompressionError) {
        setErrorMsg(t(`errors.${err.code}`));
      } else {
        setErrorMsg(t('errors.UPLOAD_FAILED'));
      }
    } finally {
      if (!previewsKept) {
        for (const url of createdPreviews) URL.revokeObjectURL(url);
      }
      if (mounted.current) {
        setStage('idle');
        onUploadingChange?.(false);
      }
    }
  }

  function removeItem(r2Key: string) {
    onRemoved?.(r2Key);
    setItems((prev) => {
      const target = prev.find((i) => i.r2Key === r2Key);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((i) => i.r2Key !== r2Key);
    });
  }

  const busy = stage !== 'idle';

  return (
    <div className="flex flex-col gap-3">
      <input
        ref={inputRef}
        id={inputId}
        data-testid="upload-file-input"
        type="file"
        accept="image/*,application/pdf"
        disabled={disabled || busy}
        onChange={handleFileChange}
        className="sr-only"
      />
      <input
        ref={cameraRef}
        id={cameraId}
        data-testid="upload-camera-input"
        type="file"
        accept="image/*"
        capture="environment"
        disabled={disabled || busy}
        onChange={handleFileChange}
        className="sr-only"
      />
      <div className="flex flex-col gap-2 sm:flex-row">
        <button
          type="button"
          data-testid="upload-pick-btn"
          disabled={disabled || busy}
          onClick={() => inputRef.current?.click()}
          className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-base font-medium text-slate-800 active:scale-[0.98] active:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          {busy ? <Loader2 aria-hidden className="size-5 animate-spin" /> : <ImagePlus aria-hidden className="size-5" />}
          <span>{stage === 'compressing' ? t('compressing') : stage === 'uploading' ? t('uploading') : t('pickLabel')}</span>
        </button>
        <button
          type="button"
          data-testid="upload-camera-btn"
          disabled={disabled || busy}
          onClick={() => cameraRef.current?.click()}
          className="inline-flex min-h-12 shrink-0 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-3 text-base font-medium text-slate-800 active:scale-[0.98] active:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <Camera aria-hidden className="size-5" />
          <span>{t('takePhoto')}</span>
        </button>
      </div>
      <p className="text-sm text-slate-600">{t('cameraHint')}</p>

      <div aria-live="polite">
        {errorMsg && (
          <p role="alert" data-testid="upload-error" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-800">
            {errorMsg}
          </p>
        )}
      </div>

      {items.length > 0 && (
        <ul data-testid="upload-preview-list" className="flex flex-col gap-2">
          {items.map((it) => (
            <li key={it.r2Key} className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-2">
              {it.previewUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element -- local blob: preview URL before/after R2 PUT */
                <img src={it.previewUrl} alt={it.fileName} className="size-12 shrink-0 rounded object-cover" />
              ) : (
                <div className="flex size-12 shrink-0 items-center justify-center rounded bg-slate-100 text-slate-600">
                  <FileText aria-hidden className="size-6" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-900">{it.fileName}</p>
                <p className="text-xs text-slate-500">
                  {it.mime} · {Math.ceil(it.sizeBytes / 1024)} KB
                  {it.width && it.height ? ` · ${it.width}×${it.height}` : ''}
                </p>
              </div>
              <button
                type="button"
                aria-label={t('remove')}
                onClick={() => removeItem(it.r2Key)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-600 active:bg-slate-100"
              >
                <Trash2 aria-hidden className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

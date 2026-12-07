'use client';

import { Camera, ImagePlus } from 'lucide-react';
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { PreviewAttachment, UploadErrorCode, UploadedAttachment } from './upload-client';

export type { UploadedAttachment, UploadErrorCode };

const AttachmentPreviewList = lazy(() =>
  import('./attachment-preview-list').then((m) => ({ default: m.AttachmentPreviewList })),
);

export interface UploadPickerLabels {
  pickLabel: string;
  takePhoto: string;
  cameraHint: string;
  compressing: string;
  uploading: string;
  remove: string;
  tooManyFiles: string;
  errors: Record<UploadErrorCode, string>;
}

export interface AttachmentPickerProps {
  slug: string;
  entryKey?: string;
  expenseEntryKey?: string;
  disabled?: boolean;
  maxFiles?: number;
  labels: UploadPickerLabels;
  onUploadingChange?: (uploading: boolean) => void;
  onUploaded?: (items: UploadedAttachment[]) => Promise<void> | void;
  onRemoved?: (r2Key: string) => void;
}

/**
 * Intl-free attachment picker so pages with strict initial JS budgets (`/entry`) avoid
 * loading `next-intl` client runtime until secondary steps are opened.
 */
export function LocalizedAttachmentPicker({
  slug,
  entryKey,
  expenseEntryKey,
  disabled = false,
  maxFiles = 5,
  labels,
  onUploadingChange,
  onUploaded,
  onRemoved,
}: AttachmentPickerProps) {
  const inputId = useId();
  const cameraId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState<'idle' | 'compressing' | 'uploading'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [items, setItems] = useState<PreviewAttachment[]>([]);

  const itemsRef = useRef<PreviewAttachment[]>([]);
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

    try {
      const { uploadAttachmentFile } = await import('./upload-client');
      const result = await uploadAttachmentFile({
        file,
        slug,
        entryKey,
        expenseEntryKey,
        maxFiles,
        existingCount: items.length,
        isMounted: () => mounted.current,
        onStageChange: (nextStage) => {
          if (mounted.current) setStage(nextStage);
        },
      });
      if (!mounted.current) return;

      if (!result.ok) {
        if ('cancelled' in result) return;
        setErrorMsg(result.errorCode === 'TOO_MANY_FILES' ? labels.tooManyFiles : labels.errors[result.errorCode]);
        return;
      }

      await onUploaded?.(
        result.items.map(({ r2Key, mime, sizeBytes, width, height }) => ({ r2Key, mime, sizeBytes, width, height })),
      );
      if (!mounted.current) return;
      setItems((prev) => [...prev, ...result.items]);
    } catch {
      if (mounted.current) {
        setErrorMsg(labels.errors.UPLOAD_FAILED);
      }
    } finally {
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
          {busy ? (
            <span aria-hidden="true" className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
          ) : (
            <ImagePlus aria-hidden className="size-5" />
          )}
          <span>{stage === 'compressing' ? labels.compressing : stage === 'uploading' ? labels.uploading : labels.pickLabel}</span>
        </button>
        <button
          type="button"
          data-testid="upload-camera-btn"
          disabled={disabled || busy}
          onClick={() => cameraRef.current?.click()}
          className="inline-flex min-h-12 shrink-0 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-3 text-base font-medium text-slate-800 active:scale-[0.98] active:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          <Camera aria-hidden className="size-5" />
          <span>{labels.takePhoto}</span>
        </button>
      </div>
      <p className="text-sm text-slate-600">{labels.cameraHint}</p>

      <div aria-live="polite">
        {errorMsg && (
          <p role="alert" data-testid="upload-error" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-rose-800">
            {errorMsg}
          </p>
        )}
      </div>

      {items.length > 0 && (
        <Suspense fallback={null}>
          <AttachmentPreviewList items={items} removeLabel={labels.remove} onRemove={removeItem} />
        </Suspense>
      )}
    </div>
  );
}

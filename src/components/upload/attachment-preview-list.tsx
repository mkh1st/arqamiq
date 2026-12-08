'use client';

import { FileText, Trash2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { PreviewAttachment } from './upload-client';

export function AttachmentPreviewList({
  items,
  removeLabel,
  onRemove,
}: {
  items: PreviewAttachment[];
  removeLabel: string;
  onRemove: (r2Key: string) => void;
}) {
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  useEffect(() => {
    return () => {
      for (const it of itemsRef.current) {
        if (it.previewUrl) URL.revokeObjectURL(it.previewUrl);
      }
    };
  }, []);
  return (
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
            aria-label={removeLabel}
            onClick={() => {
              if (it.previewUrl) URL.revokeObjectURL(it.previewUrl);
              onRemove(it.r2Key);
            }}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-600 active:bg-slate-100"
          >
            <Trash2 aria-hidden className="size-4" />
          </button>
        </li>
      ))}
    </ul>
  );
}

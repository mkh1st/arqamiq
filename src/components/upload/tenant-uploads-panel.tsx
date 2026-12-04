'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { attachmentUrl } from '@/lib/attachment-url';
import { saveAttachmentAction } from '@/server/uploads/actions';
import { AttachmentPicker, type UploadedAttachment } from './attachment-picker';

export interface SavedAttachmentItem {
  id: string;
  r2Key: string;
  mime: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
}

const KNOWN_ERRORS = new Set(['FORBIDDEN', 'TENANT_SUSPENDED', 'READ_ONLY', 'INVALID_INPUT', 'SERVER_ERROR']);

export function TenantUploadsPanel({
  slug,
  tenantId,
  canUpload,
  initialAttachments,
}: {
  slug: string;
  tenantId: string;
  canUpload: boolean;
  initialAttachments: SavedAttachmentItem[];
}) {
  const t = useTranslations('uploads');
  const [saved, setSaved] = useState<SavedAttachmentItem[]>(initialAttachments);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);

  const mapErr = (code: string) => t(`errors.${KNOWN_ERRORS.has(code) ? code : 'UPLOAD_FAILED'}`);

  async function handleUploaded(items: UploadedAttachment[]) {
    setSaveErr(null);
    const newlySaved: SavedAttachmentItem[] = [];
    for (const item of items) {
      const res = await saveAttachmentAction(slug, {
        entityType: 'tenant',
        entityId: tenantId,
        ...item,
      });
      if (!res.ok) {
        setSaveErr(mapErr(res.code));
        return;
      }
      newlySaved.push({
        id: res.data.id,
        r2Key: res.data.r2Key,
        mime: res.data.mime,
        sizeBytes: res.data.sizeBytes,
        width: res.data.width,
        height: res.data.height,
      });
    }
    setSaved((prev) => [...newlySaved, ...prev]);
  }

  return (
    <div className="flex flex-col gap-6">
      {!canUpload && (
        <p data-testid="uploads-readonly" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {t('readOnlyNotice')}
        </p>
      )}
      <AttachmentPicker slug={slug} disabled={!canUpload} onUploaded={handleUploaded} />
      {saveErr && (
        <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {saveErr}
        </p>
      )}

      <section>
        <h2 className="mb-2 text-base font-semibold text-slate-900">{t('savedList')}</h2>
        {saved.length === 0 ? (
          <p data-testid="uploads-empty" className="text-sm text-slate-500">
            {t('empty')}
          </p>
        ) : (
          <ul data-testid="saved-attachments-list" className="flex flex-col gap-2">
            {saved.map((a) => (
              <li key={a.id} data-testid="attachment-item" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-900">{a.r2Key}</p>
                  <p className="text-xs text-slate-500">
                    {a.mime} · {Math.ceil(a.sizeBytes / 1024)} KB
                  </p>
                </div>
                <button
                  type="button"
                  aria-expanded={viewingId === a.id}
                  onClick={() => { setSaveErr(null); setViewingId(viewingId === a.id ? null : a.id); }}
                  className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-slate-300 px-3 text-sm font-medium text-slate-800 active:bg-slate-100 disabled:opacity-50"
                >
                  {t('view')}
                </button>
                {viewingId === a.id && (
                  <div className="basis-full">
                    {a.mime.startsWith('image/') ? (
                      // The authenticated file route serves the original, already compressed image.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img data-testid="saved-attachment-preview" src={attachmentUrl(slug, a.id)}
                        alt={t('view')} className="max-h-96 max-w-full rounded-md object-contain"
                        onError={() => setSaveErr(mapErr('NOT_FOUND'))} />
                    ) : (
                      <a href={attachmentUrl(slug, a.id)} target="_blank" rel="noopener noreferrer"
                        className="inline-flex min-h-11 items-center text-brand underline">{t('viewPdf')}</a>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

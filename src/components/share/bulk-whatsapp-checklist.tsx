'use client';

import { AlertCircle, CheckCircle2, Info, Loader2, MessageCircle, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { buildWhatsappLink, normalizeWhatsappPhone } from '@/lib/whatsapp';

export interface ChecklistRecipient {
  id: string;
  name: string;
  phone: string | null;
  code?: string | null;
}

export interface BulkWhatsappChecklistProps {
  recipients: ChecklistRecipient[];
  messageText: string;
  loading?: boolean;
  loadError?: string | null;
  onRetry?: () => void;
  onRecipientTapped?: (recipient: ChecklistRecipient, doneCount: number, totalCount: number) => void;
}

/**
 * Multi-recipient tap-by-tap WhatsApp checklist.
 * Explicitly informs the user that WhatsApp has no bulk send without WhatsApp Business API
 * and opens `wa.me/<number>?text=...` one recipient at a time, tracking done state per member.
 */
export function BulkWhatsappChecklist({
  recipients,
  messageText,
  loading = false,
  loadError = null,
  onRetry,
  onRecipientTapped,
}: BulkWhatsappChecklistProps) {
  const t = useTranslations('share');
  const [doneIds, setDoneIds] = useState<ReadonlySet<string>>(() => new Set());

  const validRecipients = useMemo(
    () =>
      recipients.map((r) => {
        const normalized = normalizeWhatsappPhone(r.phone);
        const link = normalized ? buildWhatsappLink({ phone: normalized, text: messageText }) : null;
        return { recipient: r, normalized, href: link?.href ?? null };
      }),
    [recipients, messageText],
  );

  const sendableTotal = validRecipients.filter((x) => x.href !== null).length;
  const doneCount = validRecipients.filter((x) => x.href !== null && doneIds.has(x.recipient.id)).length;

  function markDone(r: ChecklistRecipient) {
    setDoneIds((prev) => {
      if (prev.has(r.id)) return prev;
      const next = new Set(prev);
      next.add(r.id);
      onRecipientTapped?.(r, next.size, sendableTotal);
      return next;
    });
  }

  function unmarkDone(id: string) {
    setDoneIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }

  return (
    <div className="flex flex-col gap-3" data-testid="share-bulk-checklist">
      <div
        role="note"
        data-testid="share-bulk-api-notice"
        className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"
      >
        <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-700" />
        <p className="leading-snug">{t('bulkNotice')}</p>
      </div>

      {loading && (
        <div className="flex items-center justify-center gap-2 py-6 text-sm text-slate-600" role="status">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>{t('bulkLoading')}</span>
        </div>
      )}

      {!loading && loadError && <ErrorState title={loadError} onRetry={onRetry} />}

      {!loading && !loadError && recipients.length === 0 && <EmptyState title={t('bulkEmpty')} />}

      {!loading && !loadError && recipients.length > 0 && (
        <>
          <div className="flex items-center justify-between rounded-lg bg-slate-100 px-3 py-2 text-sm font-medium text-slate-700">
            <span data-testid="share-bulk-progress">{t('bulkProgress', { done: doneCount, total: sendableTotal })}</span>
          </div>

          <ul className="flex flex-col divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {validRecipients.map(({ recipient, normalized, href }) => {
              const isDone = doneIds.has(recipient.id);
              return (
                <li
                  key={recipient.id}
                  data-testid={`bulk-row-${recipient.id}`}
                  className="flex items-center justify-between gap-3 px-3.5 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-semibold text-slate-900">{recipient.name}</p>
                      {recipient.code && (
                        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-xs tabular-nums text-slate-600">
                          {recipient.code}
                        </span>
                      )}
                    </div>
                    {normalized ? (
                      <p className="mt-0.5 text-xs tabular-nums text-slate-500">+{normalized}</p>
                    ) : (
                      <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-rose-600">
                        <AlertCircle aria-hidden="true" className="size-3.5" />
                        <span>{t('bulkInvalidPhone')}</span>
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {href ? (
                      <>
                        <Button
                          asChild
                          size="default"
                          variant={isDone ? 'secondary' : 'default'}
                          className="min-h-11 px-3"
                        >
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid={`bulk-wa-link-${recipient.id}`}
                            onClick={() => markDone(recipient)}
                          >
                            {isDone ? (
                              <CheckCircle2 aria-hidden="true" className="size-4 text-emerald-700" />
                            ) : (
                              <MessageCircle aria-hidden="true" className="size-4" />
                            )}
                            <span>{isDone ? t('bulkSentDone') : t('bulkSendOne')}</span>
                          </a>
                        </Button>
                        {isDone && (
                          <button
                            type="button"
                            aria-label={t('bulkUndo')}
                            data-testid={`bulk-undo-${recipient.id}`}
                            onClick={() => unmarkDone(recipient.id)}
                            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 active:bg-slate-100"
                          >
                            <RotateCcw aria-hidden="true" className="size-4" />
                          </button>
                        )}
                      </>
                    ) : (
                      <span className="inline-flex min-h-11 items-center rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-400">
                        {t('bulkInvalidPhone')}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

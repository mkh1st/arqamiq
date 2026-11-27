'use client';

import { CheckCircle2, FileUp, Info, Loader2, MessageCircle, ShieldCheck, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  buildWhatsappLink,
  canShareFiles,
  normalizeWhatsappPhone,
  renderWhatsappTemplate,
  shareFileOrFallback,
  triggerBlobDownload,
  truncateWhatsappText,
  WHATSAPP_TEMPLATES,
  WHATSAPP_TEXT_MAX_CHARS,
  type WhatsappTemplateKey,
} from '@/lib/whatsapp';
import { listShareRecipientsAction, recordShareAuditAction } from '@/server/share/actions';
import { BulkWhatsappChecklist, type ChecklistRecipient } from './bulk-whatsapp-checklist';

export interface WhatsAppShareTemplateVars {
  institution: string;
  receiptNo?: string;
  amount?: string;
  donor?: string;
  period?: string;
  url?: string;
}

export interface WhatsAppShareSheetProps {
  open: boolean;
  onClose: () => void;
  locale: 'bn' | 'en';
  defaultPhone?: string | null;
  tenantSlug?: string;
  receiptId?: string;
  templateVars: WhatsAppShareTemplateVars;
  /** Optional PDF generator used for Web Share API (`navigator.share({ files })`) + download fallback. */
  onPreparePdfFile?: () => Promise<{ file: File; blob: Blob }>;
  initialRecipients?: ChecklistRecipient[];
}

const TEMPLATE_KEYS: readonly WhatsappTemplateKey[] = ['receipt', 'receipt_donor', 'pledge_reminder', 'general_notice'];
const AUDIT_TEMPLATE_MAP: Record<WhatsappTemplateKey, 'receipt' | 'receipt_donor' | 'pledge_reminder' | 'general_notice'> = {
  receipt: 'receipt',
  receipt_donor: 'receipt_donor',
  pledge_reminder: 'pledge_reminder',
  general_notice: 'general_notice',
};

const noopSubscribe = () => () => {};
const getClientCanShareFiles = () => canShareFiles();
const getServerCanShareFiles = () => false;

/**
 * Reusable WhatsApp share sheet:
 * 1) Single recipient (`wa.me/<number>?text=...`) with editable bn/en templates & no PINs/passwords
 * 2) File sharing via Web Share API (`navigator.share({ files })` -> OS sheet for WhatsApp/Groups) with desktop download + text link fallback
 * 3) Multi-recipient tap-by-tap checklist when `tenantSlug` or `initialRecipients` are available
 */
export function WhatsAppShareSheet({
  open,
  onClose,
  locale,
  defaultPhone,
  tenantSlug,
  receiptId,
  templateVars,
  onPreparePdfFile,
  initialRecipients,
}: WhatsAppShareSheetProps) {
  const t = useTranslations('share');

  const defaultTemplateKey: WhatsappTemplateKey = templateVars.donor ? 'receipt_donor' : 'receipt';

  const [tab, setTab] = useState<'single' | 'bulk'>('single');
  const [phoneInput, setPhoneInput] = useState(defaultPhone ?? '');
  const [templateLang, setTemplateLang] = useState<'bn' | 'en'>(locale);
  const [templateKey, setTemplateKey] = useState<WhatsappTemplateKey>(defaultTemplateKey);
  const [message, setMessage] = useState(() =>
    renderWhatsappTemplate(WHATSAPP_TEMPLATES[locale][defaultTemplateKey], templateVars),
  );
  const [customEdited, setCustomEdited] = useState(false);

  const [fileBusy, setFileBusy] = useState(false);
  const [fileStatus, setFileStatus] = useState<'idle' | 'shared' | 'fallback' | 'cancelled' | 'error'>('idle');
  const supportsFileShare = useSyncExternalStore(noopSubscribe, getClientCanShareFiles, getServerCanShareFiles);

  const [recipients, setRecipients] = useState<ChecklistRecipient[]>(initialRecipients ?? []);
  const [recipientsLoaded, setRecipientsLoaded] = useState(Boolean(initialRecipients));
  const [recipientsLoading, setRecipientsLoading] = useState(false);
  const [recipientsError, setRecipientsError] = useState<string | null>(null);

  const applyTemplate = useCallback(
    (nextLang: 'bn' | 'en', nextKey: WhatsappTemplateKey) => {
      setTemplateLang(nextLang);
      setTemplateKey(nextKey);
      setCustomEdited(false);
      setMessage(renderWhatsappTemplate(WHATSAPP_TEMPLATES[nextLang][nextKey], templateVars));
    },
    [templateVars],
  );

  const loadRecipients = useCallback(async () => {
    if (!tenantSlug) return;
    setRecipientsLoading(true);
    setRecipientsError(null);
    try {
      const res = await listShareRecipientsAction(tenantSlug);
      if (res.ok) {
        setRecipients(res.data);
        setRecipientsLoaded(true);
      } else {
        setRecipientsError(t('bulkLoadError'));
      }
    } catch {
      setRecipientsError(t('bulkLoadError'));
    } finally {
      setRecipientsLoading(false);
    }
  }, [tenantSlug, t]);

  function handleSelectBulkTab() {
    setTab('bulk');
    if (tenantSlug && !recipientsLoaded && !recipientsLoading) {
      void loadRecipients();
    }
  }

  const normalizedPhone = useMemo(() => normalizeWhatsappPhone(phoneInput), [phoneInput]);
  const hasPhoneText = phoneInput.trim().length > 0;
  const phoneInvalid = hasPhoneText && normalizedPhone === null;

  const builtLink = useMemo(
    () => buildWhatsappLink({ phone: phoneInput, text: message }),
    [phoneInput, message],
  );
  const clippedPreview = useMemo(() => truncateWhatsappText(message), [message]);
  const charCount = Array.from(message).length;

  const auditShare = useCallback(
    (channel: 'whatsapp_link' | 'web_share_file' | 'file_download_fallback' | 'bulk_checklist_step', count: number, hasFile = false) => {
      if (!tenantSlug) return;
      void recordShareAuditAction(tenantSlug, {
        channel,
        receiptId,
        recipientCount: count,
        templateKey: customEdited ? 'custom' : AUDIT_TEMPLATE_MAP[templateKey],
        hasFile,
      }).catch(() => {
        // Non-blocking audit telemetry; never interrupt share UX
      });
    },
    [tenantSlug, receiptId, customEdited, templateKey],
  );

  async function handleSharePdfFile() {
    if (!onPreparePdfFile || fileBusy) return;
    setFileBusy(true);
    setFileStatus('idle');
    try {
      const { file, blob } = await onPreparePdfFile();
      const outcome = await shareFileOrFallback({
        file,
        title: templateVars.receiptNo ? `${templateVars.institution} — ${templateVars.receiptNo}` : templateVars.institution,
        text: builtLink.text,
        downloadFallback: () => triggerBlobDownload(blob, file.name),
      });
      setFileStatus(outcome);
      if (outcome === 'shared') {
        auditShare('web_share_file', 1, true);
      } else if (outcome === 'fallback') {
        auditShare('file_download_fallback', 1, true);
      }
    } catch {
      setFileStatus('error');
    } finally {
      setFileBusy(false);
    }
  }

  const showBulkTab = Boolean(tenantSlug || (initialRecipients && initialRecipients.length > 0));

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={t('sheetTitle')}
      description={t('sheetDesc')}
      closeLabel={t('close')}
    >
      <div className="flex flex-col gap-4 pb-2">
        {showBulkTab && (
          <div role="tablist" aria-label={t('sheetTitle')} className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'single'}
              data-testid="share-tab-single"
              onClick={() => setTab('single')}
              className={cn(
                'flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-semibold transition-colors',
                tab === 'single' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900',
              )}
            >
              <MessageCircle aria-hidden="true" className="size-4" />
              <span>{t('tabs.single')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'bulk'}
              data-testid="share-tab-bulk"
              onClick={handleSelectBulkTab}
              className={cn(
                'flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-semibold transition-colors',
                tab === 'bulk' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900',
              )}
            >
              <Users aria-hidden="true" className="size-4" />
              <span>{t('tabs.bulk')}</span>
            </button>
          </div>
        )}

        {/* Security reminder (visible across modes) */}
        <div
          data-testid="share-no-secrets-notice"
          className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600"
        >
          <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-brand" />
          <span>{t('noSecretsNotice')}</span>
        </div>

        {/* Message template & editor (shared between single & bulk modes) */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium text-slate-700">{t('templateLabel')}</span>
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5" role="group" aria-label={t('templateLangLabel')}>
              {(['bn', 'en'] as const).map((lng) => (
                <button
                  key={lng}
                  type="button"
                  data-testid={`share-lang-${lng}`}
                  onClick={() => applyTemplate(lng, templateKey)}
                  className={cn(
                    'min-h-9 rounded-md px-2.5 text-xs font-semibold transition-colors',
                    templateLang === lng ? 'bg-white text-brand shadow-xs' : 'text-slate-600 hover:text-slate-900',
                  )}
                >
                  {lng === 'bn' ? 'বাংলা' : 'EN'}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {TEMPLATE_KEYS.map((key) => {
              const labelKey =
                key === 'receipt'
                  ? 'templates.receipt'
                  : key === 'receipt_donor'
                    ? 'templates.receiptDonor'
                    : key === 'pledge_reminder'
                      ? 'templates.pledgeReminder'
                      : 'templates.generalNotice';
              return (
                <button
                  key={key}
                  type="button"
                  data-testid={`share-tpl-${key}`}
                  onClick={() => applyTemplate(templateLang, key)}
                  className={cn(
                    'min-h-10 rounded-full border px-3 text-xs font-medium transition-colors',
                    templateKey === key && !customEdited
                      ? 'border-brand bg-brand-soft text-brand'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                  )}
                >
                  {t(labelKey)}
                </button>
              );
            })}
          </div>

          <label htmlFor="share-message-editor" className="mt-1 text-sm font-medium text-slate-700">
            {t('messageLabel')}
          </label>
          <textarea
            id="share-message-editor"
            rows={3}
            data-testid="share-message-input"
            value={message}
            onChange={(e) => {
              setMessage(e.target.value);
              setCustomEdited(true);
            }}
            className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900 shadow-xs focus:border-brand focus:outline-2 focus:outline-offset-0 focus:outline-brand"
          />
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className={cn(clippedPreview.truncated && 'font-medium text-amber-700')}>
              {clippedPreview.truncated ? t('truncatedWarning') : ''}
            </span>
            <span className="tabular-nums">{t('charCount', { count: charCount, max: WHATSAPP_TEXT_MAX_CHARS })}</span>
          </div>
        </div>

        {tab === 'single' ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="share-phone-input" className="text-sm font-medium text-slate-700">
                {t('phoneLabel')}
              </label>
              <Input
                id="share-phone-input"
                type="tel"
                inputMode="tel"
                data-testid="share-phone-input"
                placeholder={t('phonePlaceholder')}
                value={phoneInput}
                onChange={(e) => setPhoneInput(e.target.value)}
              />
              {phoneInvalid ? (
                <p className="text-xs font-medium text-rose-600" data-testid="share-phone-status">
                  {t('phoneHintInvalid')}
                </p>
              ) : normalizedPhone ? (
                <p className="text-xs font-medium tabular-nums text-emerald-700" data-testid="share-phone-status">
                  {t('phoneHintValid', { phone: normalizedPhone })}
                </p>
              ) : (
                <p className="text-xs text-slate-500" data-testid="share-phone-status">
                  {t('phoneHintBlank')}
                </p>
              )}
            </div>

            <Button asChild size="lg" className="w-full">
              <a
                href={builtLink.href}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="share-wa-send-link"
                onClick={() => auditShare('whatsapp_link', 1, false)}
              >
                <MessageCircle aria-hidden="true" className="size-4" />
                <span>{t('sendWhatsappBtn')}</span>
              </a>
            </Button>

            {onPreparePdfFile && (
              <div className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  disabled={fileBusy}
                  data-testid="share-file-btn"
                  data-supports-web-share={supportsFileShare ? 'true' : 'false'}
                  onClick={handleSharePdfFile}
                  className="w-full"
                >
                  {fileBusy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <FileUp aria-hidden="true" className="size-4" />}
                  <span>{fileBusy ? t('sharingPdfBtn') : t('sharePdfBtn')}</span>
                </Button>
                <p className="text-xs leading-relaxed text-slate-600">{t('shareSheetHint')}</p>

                {fileStatus === 'shared' && (
                  <p data-testid="share-file-shared-notice" className="flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                    <CheckCircle2 aria-hidden="true" className="size-4 shrink-0" />
                    <span>{t('fileSharedSuccess')}</span>
                  </p>
                )}
                {fileStatus === 'cancelled' && (
                  <p className="text-xs text-slate-600">{t('fileShareCancelled')}</p>
                )}
                {fileStatus === 'fallback' && (
                  <div
                    role="status"
                    data-testid="share-file-fallback-notice"
                    className="flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50 p-2.5 text-xs text-sky-900"
                  >
                    <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-sky-700" />
                    <span>{t('fileFallbackNotice')}</span>
                  </div>
                )}
                {fileStatus === 'error' && (
                  <p className="text-xs font-medium text-rose-600">{t('fileShareError')}</p>
                )}
              </div>
            )}
          </div>
        ) : (
          <BulkWhatsappChecklist
            recipients={recipients}
            messageText={builtLink.text}
            loading={recipientsLoading}
            loadError={recipientsError}
            onRetry={loadRecipients}
            onRecipientTapped={(_recipient, _done, total) => {
              auditShare('bulk_checklist_step', Math.max(1, total), false);
            }}
          />
        )}
      </div>
    </BottomSheet>
  );
}

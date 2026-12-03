'use client';

import { Pencil, Plus, Power, Wallet } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/states';
import { cn } from '@/lib/utils';
import {
  createPaymentMethodAction,
  togglePaymentMethodActiveAction,
  updatePaymentMethodAction,
} from '@/server/settings/actions';
import type { PaymentMethodSettingsDto, SettingsErrorCode } from '@/server/settings/service';
import { PAYMENT_METHOD_TYPE_LIST, resolveFieldError } from './settings-helpers';

const merchantFields = ['appKey', 'appSecret', 'username', 'password'] as const;

type PmSheetState =
  | { mode: 'closed' }
  | { mode: 'create' }
  | { mode: 'edit'; pm: PaymentMethodSettingsDto };

function sortPaymentMethods(list: PaymentMethodSettingsDto[]): PaymentMethodSettingsDto[] {
  return [...list].sort(
    (a, b) => Number(b.isActive) - Number(a.isActive) || Number(b.type === 'cash') - Number(a.type === 'cash'),
  );
}

export function PaymentMethodsTab({
  slug,
  writable,
  paymentMethods,
  setPaymentMethods,
  formatErr,
  onSuccess,
  onError,
}: {
  slug: string;
  writable: boolean;
  paymentMethods: PaymentMethodSettingsDto[];
  setPaymentMethods: Dispatch<SetStateAction<PaymentMethodSettingsDto[]>>;
  formatErr: (code: SettingsErrorCode) => string;
  onSuccess: (text: string) => void;
  onError: (code: SettingsErrorCode) => void;
}) {
  const t = useTranslations('settings');
  const [sheet, setSheet] = useState<PmSheetState>({ mode: 'closed' });
  const [type, setType] = useState<PaymentMethodSettingsDto['type']>('bank');
  const [label, setLabel] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [merchant, setMerchant] = useState<Partial<Record<(typeof merchantFields)[number], string>>>({});
  const [merchantWebhookSecret, setMerchantWebhookSecret] = useState('');
  const [merchantSandbox, setMerchantSandbox] = useState(true);
  const [bkashCheckoutEnabled, setBkashCheckoutEnabled] = useState(false);
  const [donorTransferEnabled, setDonorTransferEnabled] = useState(false);
  const supportsManualTransfer = type === 'bank' || type === 'bkash';
  const hasMerchantInput = Object.values(merchant).some((value) => (value ?? '').trim().length > 0) || Boolean(merchantWebhookSecret.trim());
  const canEnableCheckout = hasMerchantInput || (sheet.mode === 'edit' && sheet.pm.hasBkashMerchant);
  const [pending, setPending] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]> | undefined>();

  const openCreate = () => {
    setType('bank');
    setDonorTransferEnabled(false);
    setLabel('');
    setAccountNumber('');
    setMerchant({});
    setMerchantWebhookSecret('');
    setMerchantSandbox(true);
    setBkashCheckoutEnabled(false);
    setFormErr(null);
    setFieldErrors(undefined);
    setSheet({ mode: 'create' });
  };

  const openEdit = (pm: PaymentMethodSettingsDto) => {
    setType(pm.type);
    setDonorTransferEnabled(pm.donorTransferEnabled);
    setLabel(pm.label);
    setAccountNumber(pm.accountNumber ?? '');
    setMerchant({});
    setMerchantWebhookSecret('');
    setMerchantSandbox(pm.bkashSandbox);
    setBkashCheckoutEnabled(pm.bkashCheckoutEnabled);
    setFormErr(null);
    setFieldErrors(undefined);
    setSheet({ mode: 'edit', pm });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending || sheet.mode === 'closed') return;
    setPending(true);
    setFormErr(null);
    setFieldErrors(undefined);

    const bkashMerchant = type === 'bkash' && hasMerchantInput
      ? { ...merchant, sandbox: merchantSandbox, webhookSecret: merchantWebhookSecret.trim() || undefined }
      : undefined;
    const shareTransfer = supportsManualTransfer && donorTransferEnabled;
    const checkoutFlag = type === 'bkash' ? bkashCheckoutEnabled : undefined;
    const res =
      sheet.mode === 'create'
        ? await createPaymentMethodAction(slug, {
            type,
            label,
            accountNumber,
            bkashMerchant,
            bkashCheckoutEnabled: checkoutFlag,
            donorTransferEnabled: shareTransfer,
          })
        : await updatePaymentMethodAction(slug, {
            id: sheet.pm.id,
            label,
            accountNumber,
            bkashMerchant,
            bkashCheckoutEnabled: checkoutFlag,
            donorTransferEnabled: shareTransfer,
          });

    setPending(false);

    if (!res.ok) {
      setFieldErrors(res.fieldErrors);
      setFormErr(formatErr(res.code));
      return;
    }

    setPaymentMethods((prev) => {
      const exists = prev.some((pm) => pm.id === res.data.id);
      const next = exists ? prev.map((pm) => (pm.id === res.data.id ? res.data : pm)) : [...prev, res.data];
      return sortPaymentMethods(next);
    });
    const msg = sheet.mode === 'create' ? t('paymentMethods.savedCreated') : t('paymentMethods.savedUpdated');
    setMerchant({});
    setMerchantWebhookSecret('');
    setSheet({ mode: 'closed' });
    onSuccess(msg);
  };

  const handleToggleActive = async (pm: PaymentMethodSettingsDto) => {
    if (!writable || togglingId) return;
    setTogglingId(pm.id);
    const res = await togglePaymentMethodActiveAction(slug, { id: pm.id, isActive: !pm.isActive });
    setTogglingId(null);
    if (!res.ok) {
      onError(res.code);
      return;
    }
    setPaymentMethods((prev) => sortPaymentMethods(prev.map((item) => (item.id === res.data.id ? res.data : item))));
    onSuccess(res.data.isActive ? t('paymentMethods.savedActivated') : t('paymentMethods.savedDeactivated'));
  };

  return (
    <section className="flex flex-col gap-4" aria-label={t('tabs.paymentMethods')}>
      <div className="flex justify-end">
        <Button
          type="button"
          size="lg"
          disabled={!writable}
          data-testid="add-pm-btn"
          onClick={openCreate}
          className="w-full sm:w-auto"
        >
          <Plus aria-hidden="true" className="size-4" />
          <span>{t('actions.addPaymentMethod')}</span>
        </Button>
      </div>

      {paymentMethods.length === 0 ? (
        <EmptyState title={t('paymentMethods.empty')} />
      ) : (
        <ul className="flex flex-col gap-3" data-testid="pm-list">
          {paymentMethods.map((pm) => (
            <li
              key={pm.id}
              data-testid={`pm-card-${pm.id}`}
              className={cn(
                'flex flex-col gap-3 rounded-2xl border bg-white p-4 shadow-2xs sm:flex-row sm:items-center sm:justify-between',
                pm.isActive ? 'border-slate-200' : 'border-slate-200 bg-slate-50/70 opacity-80',
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Wallet aria-hidden="true" className="size-4 shrink-0 text-brand" />
                  <span className="text-base font-semibold text-slate-900">{pm.label}</span>
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                    {t(`paymentMethods.types.${pm.type}`)}
                  </span>
                  <span
                    className={cn(
                      'rounded-full px-2.5 py-0.5 text-xs font-medium',
                      pm.isActive ? 'bg-emerald-100 text-emerald-900' : 'bg-slate-200 text-slate-700',
                    )}
                  >
                    {pm.isActive ? t('badges.active') : t('badges.inactive')}
                  </span>
                  {pm.type === 'bkash' && pm.bkashCheckoutEnabled && (
                    <span
                      data-testid={`pm-bkash-checkout-badge-${pm.id}`}
                      className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand"
                    >
                      {t('paymentMethods.merchant.checkoutActive')}
                    </span>
                  )}
                </div>
                {pm.accountNumber && (
                  <p className="mt-1 font-mono text-sm text-slate-600">{pm.accountNumber}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={!writable}
                  data-testid={`edit-pm-${pm.id}`}
                  onClick={() => openEdit(pm)}
                  className="flex-1 sm:flex-none"
                >
                  <Pencil aria-hidden="true" className="size-4" />
                  <span>{t('actions.edit')}</span>
                </Button>
                <Button
                  type="button"
                  variant={pm.isActive ? 'outline' : 'secondary'}
                  disabled={!writable || togglingId === pm.id}
                  data-testid={`toggle-pm-${pm.id}`}
                  onClick={() => handleToggleActive(pm)}
                  className="flex-1 sm:flex-none"
                >
                  <Power aria-hidden="true" className="size-4" />
                  <span>{pm.isActive ? t('actions.deactivate') : t('actions.activate')}</span>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <BottomSheet
        open={sheet.mode !== 'closed'}
        onClose={() => !pending && setSheet({ mode: 'closed' })}
        title={sheet.mode === 'create' ? t('paymentMethods.sheetCreate') : t('paymentMethods.sheetEdit')}
        closeLabel={t('actions.close')}
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4 pb-2">
          {formErr && (
            <div role="alert" data-testid="pm-form-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              {formErr}
            </div>
          )}

          {sheet.mode === 'create' && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="pm-type" className="text-sm font-medium text-slate-800">
                {t('paymentMethods.typeLabel')}
              </label>
              <select
                id="pm-type"
                name="type"
                value={type}
                onChange={(e) => setType(e.target.value as PaymentMethodSettingsDto['type'])}
                className="h-12 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-900"
              >
                {PAYMENT_METHOD_TYPE_LIST.map((pt) => (
                  <option key={pt} value={pt}>
                    {t(`paymentMethods.types.${pt}`)}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor="pm-label" className="text-sm font-medium text-slate-800">
              {t('paymentMethods.labelLabel')}
            </label>
            <Input
              id="pm-label"
              name="label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t('paymentMethods.labelPlaceholder')}
              aria-invalid={Boolean(fieldErrors?.label)}
              required
            />
            {resolveFieldError(fieldErrors, 'label', (k) => t(`fieldErrors.${k}`)) && (
              <p className="text-xs text-rose-700">{resolveFieldError(fieldErrors, 'label', (k) => t(`fieldErrors.${k}`))}</p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="pm-account" className="text-sm font-medium text-slate-800">
              {t('paymentMethods.accountNumberLabel')}
            </label>
            <Input
              id="pm-account"
              name="accountNumber"
              required={supportsManualTransfer && donorTransferEnabled}
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value)}
              placeholder={t('paymentMethods.accountNumberPlaceholder')}
            />
          </div>

          {supportsManualTransfer && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="donorTransferEnabled" checked={donorTransferEnabled}
                onChange={(event) => setDonorTransferEnabled(event.target.checked)} />
              {t('paymentMethods.donorTransferEnabled')}
            </label>
          )}

          {type === 'bkash' && (
            <details open={sheet.mode === 'edit' && sheet.pm.hasBkashMerchant ? true : undefined} className="rounded-lg border border-slate-200 p-3">
              <summary className="cursor-pointer font-medium">{t('paymentMethods.merchant.title')}</summary>
              <div className="mt-3 flex flex-col gap-3">
                <p className="text-sm text-slate-600">
                  {t(sheet.mode === 'edit' && sheet.pm.hasBkashMerchant
                    ? 'paymentMethods.merchant.saved'
                    : 'paymentMethods.merchant.help')}
                </p>
                {merchantFields.map((field) => (
                  <label key={field} className="flex flex-col gap-1 text-sm">
                    {t(`paymentMethods.merchant.${field}`)}
                    <Input
                      type="password"
                      autoComplete="new-password"
                      name={field}
                      maxLength={512}
                      required={hasMerchantInput}
                      value={merchant[field] ?? ''}
                      onChange={(event) => setMerchant({ ...merchant, [field]: event.target.value })}
                    />
                  </label>
                ))}
                <label className="flex flex-col gap-1 text-sm">
                  {t('paymentMethods.merchant.webhookSecret')}
                  <Input
                    type="password"
                    autoComplete="new-password"
                    name="webhookSecret"
                    maxLength={512}
                    value={merchantWebhookSecret}
                    onChange={(event) => setMerchantWebhookSecret(event.target.value)}
                  />
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="merchantSandbox"
                    checked={merchantSandbox}
                    onChange={(event) => setMerchantSandbox(event.target.checked)}
                  />
                  {t('paymentMethods.merchant.sandbox')}
                </label>
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="bkashCheckoutEnabled"
                    checked={bkashCheckoutEnabled}
                    disabled={!canEnableCheckout}
                    onChange={(event) => setBkashCheckoutEnabled(event.target.checked)}
                  />
                  <span>{t('paymentMethods.merchant.checkoutEnabled')}</span>
                </label>
              </div>
            </details>
          )}

          <div className="flex gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={pending}
              onClick={() => setSheet({ mode: 'closed' })}
              className="flex-1"
            >
              {t('actions.cancel')}
            </Button>
            <Button type="submit" size="lg" disabled={pending || !writable} data-testid="pm-save-btn" className="flex-1">
              {pending ? t('actions.saving') : t('actions.save')}
            </Button>
          </div>
        </form>
      </BottomSheet>
    </section>
  );
}

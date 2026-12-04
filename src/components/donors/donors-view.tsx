'use client';

import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Power,
  Search,
  UserPlus,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useId, useMemo, useState } from 'react';
import { Link } from '@/i18n/navigation';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import { normalizeDigits } from '@/lib/money';
import { trimText } from '@/lib/text';
import { cn } from '@/lib/utils';
import {
  createDonorAction,
  resetDonorPinAction,
  toggleDonorActiveAction,
  updateDonorAction,
} from '@/server/donors/actions';
import type { DonorDto, DonorErrorCode } from '@/server/donors/service';

type DonorSheetState =
  | { mode: 'closed' }
  | { mode: 'create' }
  | { mode: 'edit'; donor: DonorDto };

const DONOR_EXTRA_CODES = new Set<string>(['DUPLICATE_CODE', 'DUPLICATE_MOBILE']);

function sortDonors(list: DonorDto[]): DonorDto[] {
  return [...list].sort(
    (a, b) =>
      Number(b.isActive) - Number(a.isActive) ||
      a.name.localeCompare(b.name) ||
      a.donorCode.localeCompare(b.donorCode),
  );
}

function matchesClientSearch(d: DonorDto, query: string): boolean {
  const q = trimText(query);
  if (!q) return true;
  const qLower = q.toLowerCase();
  const qDigits = normalizeDigits(q).replace(/[\s()-]/g, '');
  const qE164Prefix = qDigits.startsWith('0') ? `+880${qDigits.slice(1)}` : qDigits;

  if (d.name.toLowerCase().includes(qLower)) return true;
  if (d.nameBn && d.nameBn.toLowerCase().includes(qLower)) return true;
  if (d.donorCode.toLowerCase().includes(qLower)) return true;
  if (d.mobile) {
    const mLower = d.mobile.toLowerCase();
    if (mLower.includes(qLower)) return true;
    if (qDigits.length > 0 && (mLower.includes(qDigits) || mLower.includes(qE164Prefix))) return true;
  }
  return false;
}

export function DonorsView({
  slug,
  locale,
  writable,
  canManage,
  detail = false,
  canResetPin,
  initialDonors,
}: {
  slug: string;
  locale: 'bn' | 'en';
  writable: boolean;
  canManage: boolean;
  detail?: boolean;
  canResetPin: boolean;
  initialDonors: DonorDto[];
}) {
  const t = useTranslations('donors');
  const tLedgerErr = useTranslations('errors.ledger');
  const router = useRouter();

  const searchId = useId();
  const nameId = useId();
  const nameBnId = useId();
  const mobileId = useId();
  const emailId = useId();
  const addressId = useId();
  const codeId = useId();

  const [donors, setDonors] = useState<DonorDto[]>(() => sortDonors(initialDonors));
  const [query, setQuery] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Add / Edit BottomSheet state
  const [sheet, setSheet] = useState<DonorSheetState>({ mode: 'closed' });
  const [name, setName] = useState('');
  const [nameBn, setNameBn] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [donorCode, setDonorCode] = useState('');
  const [issuePin, setIssuePin] = useState(canResetPin);
  const [pending, setPending] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]> | undefined>();

  // Reset PIN confirmation + one-time PIN display BottomSheets
  const [resetTarget, setResetTarget] = useState<DonorDto | null>(null);
  const [resetPending, setResetPending] = useState(false);
  const [resetErr, setResetErr] = useState<string | null>(null);
  const [pinInfo, setPinInfo] = useState<{ name: string; donorCode: string; pin: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const formatErr = (code: DonorErrorCode) =>
    DONOR_EXTRA_CODES.has(code) ? t(`errors.${code}`) : tLedgerErr(code);

  const fieldMsg = (field: string): string | null => {
    const code = fieldErrors?.[field]?.[0];
    if (!code) return null;
    if (
      code === 'required' ||
      code === 'tooLong' ||
      code === 'invalidMobile' ||
      code === 'invalidEmail' ||
      code === 'invalidCode' ||
      code === 'duplicate'
    ) {
      return t(`fieldErrors.${code}`);
    }
    return tLedgerErr('INVALID_INPUT');
  };

  const visibleDonors = useMemo(
    () =>
      donors.filter((d) => {
        if (!detail && !showInactive && !d.isActive) return false;
        return matchesClientSearch(d, query);
      }),
    [detail, donors, showInactive, query],
  );

  const openCreate = () => {
    setName('');
    setNameBn('');
    setMobile('');
    setEmail('');
    setAddress('');
    setDonorCode('');
    setIssuePin(canResetPin);
    setFormErr(null);
    setFieldErrors(undefined);
    setSheet({ mode: 'create' });
  };

  const openEdit = (donor: DonorDto) => {
    setName(donor.name);
    setNameBn(donor.nameBn ?? '');
    setMobile(donor.mobile ?? '');
    setEmail(donor.email ?? '');
    setAddress(donor.address ?? '');
    setDonorCode(donor.donorCode);
    setFormErr(null);
    setFieldErrors(undefined);
    setSheet({ mode: 'edit', donor });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending || sheet.mode === 'closed') return;

    const trimmedName = trimText(name);
    if (!trimmedName) {
      setFieldErrors({ name: ['required'] });
      setFormErr(formatErr('INVALID_INPUT'));
      return;
    }

    setPending(true);
    setFormErr(null);
    setFieldErrors(undefined);

    if (sheet.mode === 'create') {
      const res = await createDonorAction(slug, {
        name: trimmedName,
        nameBn,
        mobile,
        email,
        address,
        donorCode: trimText(donorCode) || null,
        issuePin: canResetPin && issuePin,
      });
      setPending(false);

      if (!res.ok) {
        setFieldErrors(res.fieldErrors);
        setFormErr(formatErr(res.code));
        return;
      }

      setDonors((prev) => sortDonors([...prev, res.data.donor]));
      setSheet({ mode: 'closed' });
      setBanner({ kind: 'success', text: t('messages.created') });

      if (res.data.initialPin) {
        setCopied(false);
        setPinInfo({
          name: displayName({ name: res.data.donor.name, nameBn: res.data.donor.nameBn }, locale),
          donorCode: res.data.donor.donorCode,
          pin: res.data.initialPin,
        });
      }
      router.refresh();
      return;
    }

    const res = await updateDonorAction(slug, {
      id: sheet.donor.id,
      name: trimmedName,
      nameBn,
      mobile,
      email,
      address,
    });
    setPending(false);

    if (!res.ok) {
      setFieldErrors(res.fieldErrors);
      setFormErr(formatErr(res.code));
      return;
    }

    setDonors((prev) => sortDonors(prev.map((d) => (d.id === res.data.id ? res.data : d))));
    setSheet({ mode: 'closed' });
    setBanner({ kind: 'success', text: t('messages.updated') });
    router.refresh();
  };

  const handleToggleActive = async (donor: DonorDto) => {
    if (togglingId || !writable || !canManage) return;
    setTogglingId(donor.id);
    const res = await toggleDonorActiveAction(slug, { id: donor.id, isActive: !donor.isActive });
    setTogglingId(null);

    if (!res.ok) {
      setBanner({ kind: 'error', text: formatErr(res.code) });
      return;
    }

    setDonors((prev) => sortDonors(prev.map((d) => (d.id === res.data.id ? res.data : d))));
    setBanner({
      kind: 'success',
      text: res.data.isActive ? t('messages.activated') : t('messages.deactivated'),
    });
    router.refresh();
  };

  const handleConfirmResetPin = async () => {
    if (!resetTarget || resetPending) return;
    setResetPending(true);
    setResetErr(null);

    const res = await resetDonorPinAction(slug, { id: resetTarget.id });
    setResetPending(false);

    if (!res.ok) {
      setResetErr(formatErr(res.code));
      return;
    }

    setDonors((prev) =>
      prev.map((d) => (d.id === res.data.donorId ? { ...d, hasPin: true } : d)),
    );
    const targetName = displayName({ name: resetTarget.name, nameBn: resetTarget.nameBn }, locale);
    setResetTarget(null);
    setCopied(false);
    setPinInfo({
      name: targetName,
      donorCode: res.data.donorCode,
      pin: res.data.pin,
    });
    setBanner({ kind: 'success', text: t('messages.pinReset') });
    router.refresh();
  };

  const handleCopyPin = async () => {
    if (!pinInfo) return;
    try {
      await navigator.clipboard.writeText(`${pinInfo.donorCode} / ${pinInfo.pin}`);
      setCopied(true);
    } catch {
      /* clipboard permission optional */
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {!writable && (
        <div
          role="status"
          data-testid="donors-readonly-notice"
          className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-700" />
          <span>{t('readOnlyNotice')}</span>
        </div>
      )}

      <div aria-live="polite">
        {banner && (
          <div
            role={banner.kind === 'error' ? 'alert' : 'status'}
            data-testid="donors-status-banner"
            className={cn(
              'flex items-start gap-2.5 rounded-xl border p-3.5 text-sm',
              banner.kind === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900',
            )}
          >
            {banner.kind === 'error' ? (
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-expense" />
            ) : (
              <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-income" />
            )}
            <span>{banner.text}</span>
          </div>
        )}
      </div>

      {/* Search + Add toolbar */}
      {!detail && <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1">
          <label htmlFor={searchId} className="sr-only">
            {t('searchPlaceholder')}
          </label>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400"
          />
          <Input
            id={searchId}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('searchPlaceholder')}
            data-testid="donor-search-input"
            className="pl-9"
          />
        </div>
        <Button
          type="button"
          size="lg"
          disabled={!writable}
          data-testid="add-donor-btn"
          onClick={openCreate}
          className="w-full shrink-0 sm:w-auto"
        >
          <UserPlus aria-hidden="true" className="size-4" />
          <span>{t('addBtn')}</span>
        </Button>
      </div>}

      {!detail && donors.some((d) => !d.isActive) && (
        <label className="inline-flex min-h-11 w-fit cursor-pointer items-center gap-2.5 rounded-lg px-1 text-sm font-medium text-slate-700">
          <input
            type="checkbox"
            checked={showInactive}
            onChange={(e) => setShowInactive(e.target.checked)}
            data-testid="donor-show-inactive"
            className="size-5 rounded border-slate-300 text-brand focus-visible:outline-2 focus-visible:outline-brand"
          />
          <span>{t('showInactive')}</span>
        </label>
      )}

      {visibleDonors.length === 0 ? (
        <EmptyState title={donors.length === 0 ? t('empty') : t('emptySearch')} />
      ) : !detail ? (
        <ul data-testid="donor-list" className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
          {visibleDonors.map((donor) => (
            <li key={donor.id} data-testid={`donor-card-${donor.id}`}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-1.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.65fr)_minmax(0,1fr)_auto]">
              <Link className="col-start-1 row-start-1 flex min-h-11 items-center gap-x-1 text-sm font-semibold text-brand [overflow-wrap:anywhere]"
                href={`/t/${slug}/donors/${donor.id}`}>
                <span>{displayName(donor, locale)} <span className="text-xs font-normal text-slate-600"
                  data-testid={`donor-code-${donor.donorCode}`}>({donor.donorCode})</span></span>
              </Link>
              <span className="col-start-1 min-w-0 text-sm tabular-nums text-slate-700 sm:col-start-2 sm:row-start-1">{donor.mobile}</span>
              <span className="col-start-1 min-w-0 text-sm text-slate-600 [overflow-wrap:anywhere] sm:col-start-3 sm:row-start-1">{donor.address}</span>
              {canManage && <Button type="button" variant="outline" disabled={!writable}
                aria-label={t('editBtn')} data-testid={`donor-edit-${donor.donorCode}`}
                onClick={() => openEdit(donor)} className="col-start-2 row-start-1 min-h-11 sm:col-start-4">
                <Pencil aria-hidden="true" className="size-4" />
                <span>{t('editBtn')}</span>
              </Button>}
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm" data-testid="donor-list">
            <thead className="border-b bg-slate-50 text-slate-700">
              <tr>
                <th scope="col" className="px-3 py-2">{t('form.nameLabel')}</th>
                <th scope="col" className="px-3 py-2">{t('table.status')}</th>
                {(canManage || canResetPin) && <th scope="col" className="px-3 py-2">{t('table.actions')}</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
          {visibleDonors.map((d) => {
            const primary = displayName({ name: d.name, nameBn: d.nameBn }, locale);
            const secondary = d.nameBn && d.nameBn !== primary ? d.nameBn : d.name !== primary ? d.name : null;

            return (
              <tr
                key={d.id}
                data-testid={`donor-card-${d.id}`}
                className={cn(
                  !d.isActive && 'bg-slate-50/80 opacity-80',
                )}
              >
                <td className="min-w-36 px-3 py-2 align-top">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-slate-900">{primary}</p>
                      {secondary && <p className="text-xs text-slate-500">{secondary}</p>}
                    </div>
                    <span
                      data-testid={`donor-code-${d.donorCode}`}
                      className="inline-flex items-center rounded-lg border border-brand/20 bg-brand-soft px-2.5 py-1 text-xs font-bold tracking-wide tabular-nums text-brand"
                    >
                      {d.donorCode}
                    </span>
                  </div>

                  <div className="flex flex-col gap-1 text-sm text-slate-600">
                    {d.mobile && (
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <Phone aria-hidden="true" className="size-3.5 shrink-0 text-slate-400" />
                        <span>{d.mobile}</span>
                      </span>
                    )}
                    {d.email && (
                      <span className="inline-flex items-center gap-1.5 break-all">
                        <Mail aria-hidden="true" className="size-3.5 shrink-0 text-slate-400" />
                        <span>{d.email}</span>
                      </span>
                    )}
                    {d.address && (
                      <span className="inline-flex items-center gap-1.5">
                        <MapPin aria-hidden="true" className="size-3.5 shrink-0 text-slate-400" />
                        <span>{d.address}</span>
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-3 py-2 align-top">
                  <div className="flex flex-col items-start gap-1">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium',
                        d.isActive ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-200 text-slate-700',
                      )}
                    >
                      {d.isActive ? (
                        <CheckCircle2 aria-hidden="true" className="size-3.5" />
                      ) : (
                        <Ban aria-hidden="true" className="size-3.5" />
                      )}
                      <span>{d.isActive ? t('statusActive') : t('statusInactive')}</span>
                    </span>
                    <span
                      data-testid={`donor-pin-status-${d.donorCode}`}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium',
                        d.hasPin ? 'bg-sky-50 text-sky-800' : 'bg-slate-100 text-slate-600',
                      )}
                    >
                      <KeyRound aria-hidden="true" className="size-3.5" />
                      <span>{d.hasPin ? t('pinSetBadge') : t('pinNotSetBadge')}</span>
                    </span>
                  </div>

                </td>

                {(canManage || canResetPin) && (
                  <td className="px-3 py-2 align-top">
                    <div className="flex flex-wrap gap-1">
                    {canManage && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!writable}
                        data-testid={`donor-edit-${d.donorCode}`}
                        onClick={() => openEdit(d)}
                      >
                        <Pencil aria-hidden="true" className="size-4" />
                        <span>{t('editBtn')}</span>
                      </Button>
                    )}
                    {canResetPin && (
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={!writable}
                        data-testid={`donor-reset-pin-${d.donorCode}`}
                        onClick={() => {
                          setResetErr(null);
                          setResetTarget(d);
                        }}
                      >
                        <KeyRound aria-hidden="true" className="size-4" />
                        <span>{t('resetPinBtn')}</span>
                      </Button>
                    )}
                    {canManage && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!writable || togglingId === d.id}
                        data-testid={`donor-toggle-${d.donorCode}`}
                        onClick={() => handleToggleActive(d)}
                      >
                        <Power aria-hidden="true" className="size-4" />
                        <span>{d.isActive ? t('deactivateBtn') : t('activateBtn')}</span>
                      </Button>
                    )}
                    </div>
                  </td>
                )}
              </tr>
            );
          })}
            </tbody>
          </table>
        </div>
      )}

      {/* Create / Edit Donor BottomSheet */}
      <BottomSheet
        open={sheet.mode !== 'closed'}
        onClose={() => {
          if (!pending) setSheet({ mode: 'closed' });
        }}
        title={sheet.mode === 'edit' ? t('form.editTitle') : t('form.createTitle')}
        closeLabel={t('form.closeLabel')}
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-3.5 pb-2" noValidate>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={nameId} className="text-sm font-medium text-slate-800">
              {t('form.nameLabel')}
            </label>
            <Input
              id={nameId}
              name="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('form.namePlaceholder')}
              maxLength={120}
              aria-invalid={Boolean(fieldMsg('name'))}
              data-testid="donor-form-name"
            />
            {fieldMsg('name') && (
              <p role="alert" className="text-xs text-expense">
                {fieldMsg('name')}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={nameBnId} className="text-sm font-medium text-slate-800">
              {t('form.nameBnLabel')}
            </label>
            <Input
              id={nameBnId}
              name="nameBn"
              value={nameBn}
              onChange={(e) => setNameBn(e.target.value)}
              placeholder={t('form.nameBnPlaceholder')}
              maxLength={120}
              aria-invalid={Boolean(fieldMsg('nameBn'))}
              data-testid="donor-form-nameBn"
            />
            {fieldMsg('nameBn') && (
              <p role="alert" className="text-xs text-expense">
                {fieldMsg('nameBn')}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={mobileId} className="text-sm font-medium text-slate-800">
              {t('form.mobileLabel')}
            </label>
            <Input
              id={mobileId}
              name="mobile"
              type="tel"
              inputMode="tel"
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              placeholder={t('form.mobilePlaceholder')}
              maxLength={25}
              aria-invalid={Boolean(fieldMsg('mobile'))}
              data-testid="donor-form-mobile"
            />
            {fieldMsg('mobile') && (
              <p role="alert" className="text-xs text-expense">
                {fieldMsg('mobile')}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={emailId} className="text-sm font-medium text-slate-800">
              {t('form.emailLabel')}
            </label>
            <Input
              id={emailId}
              name="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('form.emailPlaceholder')}
              maxLength={254}
              aria-invalid={Boolean(fieldMsg('email'))}
              data-testid="donor-form-email"
            />
            {fieldMsg('email') && (
              <p role="alert" className="text-xs text-expense">
                {fieldMsg('email')}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={addressId} className="text-sm font-medium text-slate-800">
              {t('form.addressLabel')}
            </label>
            <Input
              id={addressId}
              name="address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder={t('form.addressPlaceholder')}
              maxLength={300}
              aria-invalid={Boolean(fieldMsg('address'))}
              data-testid="donor-form-address"
            />
            {fieldMsg('address') && (
              <p role="alert" className="text-xs text-expense">
                {fieldMsg('address')}
              </p>
            )}
          </div>

          {sheet.mode === 'create' && (
            <>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={codeId} className="text-sm font-medium text-slate-800">
                  {t('form.donorCodeLabel')}
                </label>
                <Input
                  id={codeId}
                  name="donorCode"
                  value={donorCode}
                  onChange={(e) => setDonorCode(e.target.value)}
                  placeholder="D-0001"
                  maxLength={24}
                  aria-invalid={Boolean(fieldMsg('donorCode'))}
                  data-testid="donor-form-code"
                />
                <p className="text-xs text-slate-500">{t('form.donorCodeHint')}</p>
                {fieldMsg('donorCode') && (
                  <p role="alert" className="text-xs text-expense">
                    {fieldMsg('donorCode')}
                  </p>
                )}
              </div>

              {canResetPin && (
                <label className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked={issuePin}
                    onChange={(e) => setIssuePin(e.target.checked)}
                    data-testid="donor-form-issue-pin"
                    className="size-5 rounded border-slate-300 text-brand focus-visible:outline-2 focus-visible:outline-brand"
                  />
                  <span>{t('form.issuePinLabel')}</span>
                </label>
              )}
            </>
          )}

          {formErr && <ErrorState title={formErr} />}

          <Button type="submit" size="lg" disabled={pending} data-testid="donor-form-submit" className="w-full">
            {pending
              ? t('form.saving')
              : sheet.mode === 'edit'
                ? t('form.saveUpdate')
                : t('form.saveCreate')}
          </Button>
        </form>
      </BottomSheet>

      {/* Reset PIN Confirmation BottomSheet */}
      <BottomSheet
        open={resetTarget !== null}
        onClose={() => {
          if (!resetPending) setResetTarget(null);
        }}
        title={t('resetConfirm.title')}
        description={
          resetTarget
            ? t('resetConfirm.desc', {
                name: displayName({ name: resetTarget.name, nameBn: resetTarget.nameBn }, locale),
                code: resetTarget.donorCode,
              })
            : undefined
        }
        closeLabel={t('form.closeLabel')}
      >
        <div className="flex flex-col gap-4 pb-2">
          {resetErr && <ErrorState title={resetErr} />}
          <Button
            type="button"
            size="lg"
            disabled={resetPending}
            data-testid="confirm-reset-pin-btn"
            onClick={handleConfirmResetPin}
            className="w-full"
          >
            <KeyRound aria-hidden="true" className="size-4" />
            <span>{resetPending ? t('resetConfirm.pending') : t('resetConfirm.confirm')}</span>
          </Button>
        </div>
      </BottomSheet>

      {/* One-Time PIN Display BottomSheet */}
      <BottomSheet
        open={pinInfo !== null}
        onClose={() => setPinInfo(null)}
        title={t('pinSheet.title')}
        description={t('pinSheet.desc')}
        closeLabel={t('form.closeLabel')}
      >
        {pinInfo && (
          <div data-testid="donor-pin-sheet" className="flex flex-col gap-4 pb-2">
            <div className="flex flex-col gap-2 rounded-2xl border border-emerald-200 bg-brand-soft p-4 text-center">
              <span className="text-xs font-medium text-slate-600">{pinInfo.name}</span>
              <div className="flex flex-col gap-0.5">
                <span className="text-xs text-slate-500">{t('pinSheet.donorIdLabel')}</span>
                <span data-testid="donor-pin-code" className="text-lg font-bold tracking-wider tabular-nums text-slate-900">
                  {pinInfo.donorCode}
                </span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-xs text-slate-500">{t('pinSheet.pinLabel')}</span>
                <span data-testid="donor-pin-value" className="text-3xl font-bold tracking-[0.25em] tabular-nums text-brand">
                  {pinInfo.pin}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Button
                type="button"
                variant="outline"
                size="lg"
                data-testid="donor-pin-copy-btn"
                onClick={handleCopyPin}
              >
                {copied ? <Check aria-hidden="true" className="size-4" /> : <Copy aria-hidden="true" className="size-4" />}
                <span>{copied ? t('pinSheet.copied') : t('pinSheet.copy')}</span>
              </Button>
              <Button
                type="button"
                size="lg"
                data-testid="donor-pin-done-btn"
                onClick={() => setPinInfo(null)}
              >
                <span>{t('pinSheet.done')}</span>
              </Button>
            </div>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}

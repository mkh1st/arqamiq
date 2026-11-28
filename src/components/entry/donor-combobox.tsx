'use client';

import { Check, Copy, Loader2, Search, User, UserPlus, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ErrorState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import { trimText } from '@/lib/text';
import { createDonorAction, searchDonorsAction } from '@/server/donors/actions';
import type { DonorDto, DonorErrorCode } from '@/server/donors/service';

const DONOR_EXTRA_CODES = new Set<string>(['DUPLICATE_CODE', 'DUPLICATE_MOBILE']);

export interface DonorComboboxProps {
  slug: string;
  locale: 'bn' | 'en';
  writable: boolean;
  canIssuePin?: boolean;
  selectedDonor: DonorDto | null;
  payerName: string;
  onSelectDonor: (donor: DonorDto | null) => void;
  onPayerNameChange: (next: string) => void;
  disabled?: boolean;
}

export function DonorCombobox({
  slug,
  locale,
  writable,
  canIssuePin = false,
  selectedDonor,
  payerName,
  onSelectDonor,
  onPayerNameChange,
  disabled,
}: DonorComboboxProps) {
  const tEntry = useTranslations('entry');
  const tDonors = useTranslations('donors');
  const tLedgerErr = useTranslations('errors.ledger');

  const inputId = useId();
  const quickNameId = useId();
  const quickNameBnId = useId();
  const quickMobileId = useId();
  const quickAddressId = useId();

  const [resultsOpen, setResultsOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<DonorDto[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const latestReqRef = useRef(0);

  // Quick-add BottomSheet
  const [quickOpen, setQuickOpen] = useState(false);
  const [qaName, setQaName] = useState('');
  const [qaNameBn, setQaNameBn] = useState('');
  const [qaMobile, setQaMobile] = useState('');
  const [qaAddress, setQaAddress] = useState('');
  const [qaIssuePin, setQaIssuePin] = useState(false);
  const [qaPending, setQaPending] = useState(false);
  const [qaErr, setQaErr] = useState<string | null>(null);
  const [qaFieldErrs, setQaFieldErrs] = useState<Record<string, string[]> | undefined>();

  // Optional one-time PIN display if quick-add issued a PIN
  const [pinInfo, setPinInfo] = useState<{ name: string; donorCode: string; pin: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const formatErr = (code: DonorErrorCode) =>
    DONOR_EXTRA_CODES.has(code) ? tDonors(`errors.${code}`) : tLedgerErr(code);

  const fieldMsg = (field: string): string | null => {
    const code = qaFieldErrs?.[field]?.[0];
    if (!code) return null;
    if (
      code === 'required' ||
      code === 'tooLong' ||
      code === 'invalidMobile' ||
      code === 'invalidEmail' ||
      code === 'invalidCode' ||
      code === 'duplicate'
    ) {
      return tDonors(`fieldErrors.${code}`);
    }
    return tLedgerErr('INVALID_INPUT');
  };

  async function runSearch(query: string) {
    const reqId = ++latestReqRef.current;
    setSearching(true);
    try {
      const res = await searchDonorsAction(slug, { query, limit: 8 });
      if (reqId !== latestReqRef.current) return;
      if (res.ok) {
        setResults(res.data);
      }
      setHasSearched(true);
    } finally {
      if (reqId === latestReqRef.current) setSearching(false);
    }
  }

  useEffect(() => {
    if (!resultsOpen || selectedDonor) return;
    const handle = setTimeout(() => {
      void runSearch(payerName);
    }, 180);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payerName, resultsOpen, selectedDonor, slug]);

  const openQuickAdd = () => {
    setQaName(trimText(payerName));
    setQaNameBn('');
    setQaMobile('');
    setQaAddress('');
    setQaIssuePin(false);
    setQaErr(null);
    setQaFieldErrs(undefined);
    setQuickOpen(true);
  };

  const handleQuickAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (qaPending) return;
    const trimmed = trimText(qaName);
    if (!trimmed) {
      setQaFieldErrs({ name: ['required'] });
      setQaErr(formatErr('INVALID_INPUT'));
      return;
    }

    setQaPending(true);
    setQaErr(null);
    setQaFieldErrs(undefined);

    const res = await createDonorAction(slug, {
      name: trimmed,
      nameBn: qaNameBn,
      mobile: qaMobile,
      address: qaAddress,
      issuePin: canIssuePin && qaIssuePin,
    });
    setQaPending(false);

    if (!res.ok) {
      setQaFieldErrs(res.fieldErrors);
      setQaErr(formatErr(res.code));
      return;
    }

    onSelectDonor(res.data.donor);
    onPayerNameChange('');
    setResultsOpen(false);
    setQuickOpen(false);

    if (res.data.initialPin) {
      setCopied(false);
      setPinInfo({
        name: displayName({ name: res.data.donor.name, nameBn: res.data.donor.nameBn }, locale),
        donorCode: res.data.donor.donorCode,
        pin: res.data.initialPin,
      });
    }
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
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-800">
          <User aria-hidden="true" className="size-4 text-slate-500" />
          <span>{tEntry('payerLabel')}</span>
        </label>
        {!selectedDonor && (
          <Button
            type="button"
            variant="secondary"
            disabled={disabled || !writable}
            data-testid="quick-add-donor-btn"
            onClick={openQuickAdd}
            className="shrink-0 px-3 text-xs font-semibold"
          >
            <UserPlus aria-hidden="true" className="size-4" />
            <span>{tEntry('donorQuickAdd')}</span>
          </Button>
        )}
      </div>

      {selectedDonor ? (
        <div
          data-testid="selected-donor-chip"
          className="flex min-h-12 items-center justify-between gap-2 rounded-xl border border-brand/30 bg-brand-soft px-3.5 py-2"
        >
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-slate-900">
              {displayName({ name: selectedDonor.name, nameBn: selectedDonor.nameBn }, locale)}
            </p>
            <p className="text-xs font-medium tabular-nums text-brand">
              {selectedDonor.donorCode}
              {selectedDonor.mobile ? ` · ${selectedDonor.mobile}` : ''}
            </p>
          </div>
          <button
            type="button"
            aria-label={tEntry('donorClear')}
            data-testid="clear-donor-btn"
            disabled={disabled}
            onClick={() => {
              onSelectDonor(null);
              setResultsOpen(false);
            }}
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-slate-700 hover:bg-emerald-100 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400"
            />
            <Input
              id={inputId}
              type="text"
              value={payerName}
              disabled={disabled}
              maxLength={120}
              data-testid="donor-search-input"
              placeholder={tEntry('donorSearchPlaceholder')}
              onFocus={() => setResultsOpen(true)}
              onChange={(e) => {
                onPayerNameChange(e.target.value);
                setResultsOpen(true);
              }}
              className="pl-9 pr-9"
            />
            {searching && (
              <Loader2
                aria-hidden="true"
                className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-slate-400"
              />
            )}
          </div>

          {resultsOpen && (
            <div
              role="listbox"
              aria-label={tEntry('donorSelectedLabel')}
              data-testid="donor-search-results"
              className="flex max-h-56 flex-col divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-sm"
            >
              {searching && !hasSearched ? (
                <p className="px-3 py-2.5 text-xs text-slate-500">{tEntry('donorSearching')}</p>
              ) : results.length === 0 ? (
                <p className="px-3 py-2.5 text-xs text-slate-500">{tEntry('donorNoMatches')}</p>
              ) : (
                results.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    role="option"
                    aria-selected={false}
                    data-testid={`donor-option-${d.donorCode}`}
                    onClick={() => {
                      onSelectDonor(d);
                      onPayerNameChange('');
                      setResultsOpen(false);
                    }}
                    className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-50 active:bg-slate-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-900">
                        {displayName({ name: d.name, nameBn: d.nameBn }, locale)}
                      </p>
                      {d.mobile && <p className="text-xs tabular-nums text-slate-500">{d.mobile}</p>}
                    </div>
                    <span className="shrink-0 rounded-md bg-brand-soft px-2 py-0.5 text-xs font-semibold tabular-nums text-brand">
                      {d.donorCode}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}

          <p className="text-xs text-slate-500">{tEntry('donorWalkInHint')}</p>
        </div>
      )}

      {/* Quick-add donor BottomSheet */}
      <BottomSheet
        open={quickOpen}
        onClose={() => {
          if (!qaPending) setQuickOpen(false);
        }}
        title={tDonors('quickAddTitle')}
        description={tDonors('quickAddDesc')}
        closeLabel={tDonors('form.closeLabel')}
      >
        <form
          onSubmit={handleQuickAddSubmit}
          data-testid="quick-add-donor-sheet"
          className="flex flex-col gap-3.5 pb-2"
          noValidate
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={quickNameId} className="text-sm font-medium text-slate-800">
              {tDonors('form.nameLabel')}
            </label>
            <Input
              id={quickNameId}
              value={qaName}
              onChange={(e) => setQaName(e.target.value)}
              placeholder={tDonors('form.namePlaceholder')}
              maxLength={120}
              aria-invalid={Boolean(fieldMsg('name'))}
              data-testid="qa-donor-name"
            />
            {fieldMsg('name') && (
              <p role="alert" className="text-xs text-expense">
                {fieldMsg('name')}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={quickNameBnId} className="text-sm font-medium text-slate-800">
              {tDonors('form.nameBnLabel')}
            </label>
            <Input
              id={quickNameBnId}
              value={qaNameBn}
              onChange={(e) => setQaNameBn(e.target.value)}
              placeholder={tDonors('form.nameBnPlaceholder')}
              maxLength={120}
              data-testid="qa-donor-nameBn"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={quickMobileId} className="text-sm font-medium text-slate-800">
              {tDonors('form.mobileLabel')}
            </label>
            <Input
              id={quickMobileId}
              type="tel"
              inputMode="tel"
              value={qaMobile}
              onChange={(e) => setQaMobile(e.target.value)}
              placeholder={tDonors('form.mobilePlaceholder')}
              maxLength={25}
              aria-invalid={Boolean(fieldMsg('mobile'))}
              data-testid="qa-donor-mobile"
            />
            {fieldMsg('mobile') && (
              <p role="alert" className="text-xs text-expense">
                {fieldMsg('mobile')}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={quickAddressId} className="text-sm font-medium text-slate-800">
              {tDonors('form.addressLabel')}
            </label>
            <Input
              id={quickAddressId}
              value={qaAddress}
              onChange={(e) => setQaAddress(e.target.value)}
              placeholder={tDonors('form.addressPlaceholder')}
              maxLength={300}
              data-testid="qa-donor-address"
            />
          </div>

          {canIssuePin && (
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-800">
              <input
                type="checkbox"
                checked={qaIssuePin}
                onChange={(e) => setQaIssuePin(e.target.checked)}
                data-testid="qa-donor-issue-pin"
                className="size-5 rounded border-slate-300 text-brand focus-visible:outline-2 focus-visible:outline-brand"
              />
              <span>{tDonors('form.issuePinLabel')}</span>
            </label>
          )}

          {qaErr && <ErrorState title={qaErr} />}

          <Button type="submit" size="lg" disabled={qaPending} data-testid="qa-donor-submit" className="w-full">
            {qaPending ? tDonors('form.saving') : tDonors('form.saveCreate')}
          </Button>
        </form>
      </BottomSheet>

      {/* One-time PIN sheet when quick-add created a PIN */}
      <BottomSheet
        open={pinInfo !== null}
        onClose={() => setPinInfo(null)}
        title={tDonors('pinSheet.title')}
        description={tDonors('pinSheet.desc')}
        closeLabel={tDonors('form.closeLabel')}
      >
        {pinInfo && (
          <div data-testid="qa-donor-pin-sheet" className="flex flex-col gap-4 pb-2">
            <div className="flex flex-col gap-2 rounded-2xl border border-emerald-200 bg-brand-soft p-4 text-center">
              <span className="text-xs font-medium text-slate-600">{pinInfo.name}</span>
              <span className="text-lg font-bold tracking-wider tabular-nums text-slate-900">
                {pinInfo.donorCode}
              </span>
              <span className="text-3xl font-bold tracking-[0.25em] tabular-nums text-brand">
                {pinInfo.pin}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Button type="button" variant="outline" size="lg" onClick={handleCopyPin}>
                {copied ? <Check aria-hidden="true" className="size-4" /> : <Copy aria-hidden="true" className="size-4" />}
                <span>{copied ? tDonors('pinSheet.copied') : tDonors('pinSheet.copy')}</span>
              </Button>
              <Button type="button" size="lg" data-testid="qa-pin-done-btn" onClick={() => setPinInfo(null)}>
                <span>{tDonors('pinSheet.done')}</span>
              </Button>
            </div>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}

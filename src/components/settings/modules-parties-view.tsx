'use client';

import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Landmark,
  Pencil,
  Plus,
  Power,
  SlidersHorizontal,
  User,
  Users,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import { normalizeBdMobile } from '@/lib/mobile';
import { trimText } from '@/lib/text';
import { cn } from '@/lib/utils';
import type { LedgerErrorCode } from '@/server/ledger/error-codes';
import type { ModulesAndPartiesDto, PartyDto, PartyType } from '@/server/settings/modules-parties';
import {
  createPartyAction,
  togglePartyActiveAction,
  updatePartyAction,
  updateTenantModulesAction,
} from '@/server/settings/modules-parties-actions';
import { MODULE_KEYS, type TenantModuleKey, type TenantModules } from '@/server/tenants/presets';

type PartySheetState =
  | { mode: 'closed' }
  | { mode: 'create' }
  | { mode: 'edit'; party: PartyDto };

const PARTY_TYPE_LIST: readonly PartyType[] = ['person', 'bank', 'org'];

function sortParties(list: PartyDto[]): PartyDto[] {
  return [...list].sort(
    (a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name),
  );
}

function PartyTypeIcon({ type }: { type: PartyType }) {
  if (type === 'bank') return <Landmark aria-hidden="true" className="size-4 shrink-0 text-brand" />;
  if (type === 'org') return <Building2 aria-hidden="true" className="size-4 shrink-0 text-brand" />;
  return <User aria-hidden="true" className="size-4 shrink-0 text-brand" />;
}

export function ModulesPartiesView({
  slug,
  locale,
  initialData,
}: {
  slug: string;
  locale: 'bn' | 'en';
  initialData: ModulesAndPartiesDto;
}) {
  const t = useTranslations('settings.modulesPage');
  const tSettings = useTranslations('settings');
  const tLedgerErr = useTranslations('errors.ledger');
  const router = useRouter();

  const [modules, setModules] = useState<TenantModules>(initialData.modules);
  const [modulesPending, setModulesPending] = useState(false);

  const [parties, setParties] = useState<PartyDto[]>(initialData.parties);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [sheet, setSheet] = useState<PartySheetState>({ mode: 'closed' });
  const [partyType, setPartyType] = useState<PartyType>('person');
  const [partyName, setPartyName] = useState('');
  const [partyNameBn, setPartyNameBn] = useState('');
  const [partyMobile, setPartyMobile] = useState('');
  const [partyAddress, setPartyAddress] = useState('');
  const [partyNotes, setPartyNotes] = useState('');
  const [partyPending, setPartyPending] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]> | undefined>();

  const writable = initialData.writable;
  const errMsg = (code: LedgerErrorCode) => tLedgerErr(code);

  const resolveFieldErr = (field: string): string | undefined => {
    const code = fieldErrors?.[field]?.[0];
    if (!code) return undefined;
    if (code === 'required' || code === 'tooLong' || code === 'invalidMobile') {
      return t(`parties.fieldErrors.${code}`);
    }
    return errMsg('INVALID_INPUT');
  };

  const toggleModuleSwitch = (key: TenantModuleKey) => {
    if (!writable || modulesPending) return;
    setModules((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleSaveModules = async () => {
    if (!writable || modulesPending) return;
    setModulesPending(true);
    setBanner(null);

    const res = await updateTenantModulesAction(slug, modules);
    setModulesPending(false);

    if (!res.ok) {
      const msg = errMsg(res.code);
      setBanner({ kind: 'error', text: msg });
      return;
    }

    setModules(res.data);
    const savedText = t('modules.saved');
    setBanner({ kind: 'success', text: savedText });
    router.refresh();
  };

  const openCreateParty = () => {
    setPartyType('person');
    setPartyName('');
    setPartyNameBn('');
    setPartyMobile('');
    setPartyAddress('');
    setPartyNotes('');
    setFormErr(null);
    setFieldErrors(undefined);
    setSheet({ mode: 'create' });
  };

  const openEditParty = (party: PartyDto) => {
    setPartyType(party.type);
    setPartyName(party.name);
    setPartyNameBn(party.nameBn ?? '');
    setPartyMobile(party.mobile ?? '');
    setPartyAddress(party.address ?? '');
    setPartyNotes(party.notes ?? '');
    setFormErr(null);
    setFieldErrors(undefined);
    setSheet({ mode: 'edit', party });
  };

  const handlePartySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (partyPending || sheet.mode === 'closed' || !writable) return;

    const clientErrs: Record<string, string[]> = {};
    const trimmedName = trimText(partyName);
    if (trimmedName.length === 0) clientErrs.name = ['required'];
    else if (trimmedName.length > 120) clientErrs.name = ['tooLong'];

    const trimmedMobile = trimText(partyMobile);
    if (trimmedMobile.length > 0 && !normalizeBdMobile(trimmedMobile)) {
      clientErrs.mobile = ['invalidMobile'];
    }

    if (Object.keys(clientErrs).length > 0) {
      setFieldErrors(clientErrs);
      setFormErr(errMsg('INVALID_INPUT'));
      return;
    }

    setPartyPending(true);
    setFormErr(null);
    setFieldErrors(undefined);

    const payload = {
      type: partyType,
      name: partyName,
      nameBn: partyNameBn,
      mobile: partyMobile,
      address: partyAddress,
      notes: partyNotes,
    };

    const res =
      sheet.mode === 'create'
        ? await createPartyAction(slug, payload)
        : await updatePartyAction(slug, { id: sheet.party.id, ...payload });

    setPartyPending(false);

    if (!res.ok) {
      setFieldErrors(res.fieldErrors);
      setFormErr(errMsg(res.code));
      return;
    }

    setParties((prev) => {
      const exists = prev.some((p) => p.id === res.data.id);
      const next = exists ? prev.map((p) => (p.id === res.data.id ? res.data : p)) : [...prev, res.data];
      return sortParties(next);
    });

    const msg = sheet.mode === 'create' ? t('parties.savedCreated') : t('parties.savedUpdated');
    setSheet({ mode: 'closed' });
    setBanner({ kind: 'success', text: msg });
    router.refresh();
  };

  const handleTogglePartyActive = async (party: PartyDto) => {
    if (!writable || togglingId) return;
    setTogglingId(party.id);
    setBanner(null);

    const nextActive = !party.isActive;
    const res = await togglePartyActiveAction(slug, { id: party.id, isActive: nextActive });
    setTogglingId(null);

    if (!res.ok) {
      const msg = errMsg(res.code);
      setBanner({ kind: 'error', text: msg });
      return;
    }

    setParties((prev) => sortParties(prev.map((p) => (p.id === res.data.id ? res.data : p))));
    const msg = nextActive ? t('parties.savedActivated') : t('parties.savedDeactivated');
    setBanner({ kind: 'success', text: msg });
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-5">
      {!writable && (
        <div
          role="status"
          data-testid="modules-readonly-notice"
          className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-700" />
          <span>{tSettings('readOnlyNotice')}</span>
        </div>
      )}

      <div aria-live="polite">
        {banner && (
          <div
            role={banner.kind === 'error' ? 'alert' : 'status'}
            data-testid="modules-status-banner"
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

      {/* Section 1: Workspace module toggles */}
      <section
        data-testid="modules-section"
        className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
      >
        <div className="flex items-start gap-2.5">
          <SlidersHorizontal aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-brand" />
          <div className="flex flex-col gap-0.5">
            <h2 className="text-base font-semibold text-slate-900">{t('modules.title')}</h2>
            <p className="text-xs text-slate-600">{t('modules.hint')}</p>
          </div>
        </div>

        <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {MODULE_KEYS.map((key) => {
            const enabled = modules[key];
            return (
              <li
                key={key}
                className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-slate-900">
                      {t(`modules.items.${key}.label`)}
                    </span>
                    <span
                      data-testid={`module-badge-${key}`}
                      className={cn(
                        'rounded-full px-2 py-0.5 text-[11px] font-medium',
                        enabled
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-200 text-slate-700',
                      )}
                    >
                      {enabled ? t('modules.enabled') : t('modules.disabled')}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {t(`modules.items.${key}.desc`)}
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  aria-label={t(`modules.items.${key}.label`)}
                  data-testid={`module-toggle-${key}`}
                  disabled={!writable || modulesPending}
                  onClick={() => toggleModuleSwitch(key)}
                  className={cn(
                    'relative inline-flex min-h-11 min-w-14 shrink-0 items-center rounded-full px-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50',
                    enabled ? 'bg-brand' : 'bg-slate-300',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'inline-block size-6 rounded-full bg-white shadow-xs transition-transform',
                      enabled ? 'translate-x-6' : 'translate-x-0',
                    )}
                  />
                </button>
              </li>
            );
          })}
        </ul>

        <div className="flex justify-end">
          <Button
            type="button"
            data-testid="save-modules-btn"
            disabled={!writable || modulesPending}
            onClick={handleSaveModules}
            className="w-full sm:w-auto"
          >
            {modulesPending ? t('modules.saving') : t('modules.saveBtn')}
          </Button>
        </div>
      </section>

      {/* Section 2: Parties management */}
      <section
        data-testid="parties-section"
        className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <Users aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-brand" />
            <div className="flex flex-col gap-0.5">
              <h2 className="text-base font-semibold text-slate-900">{t('parties.title')}</h2>
              <p className="text-xs text-slate-600">{t('parties.hint')}</p>
            </div>
          </div>

          <Button
            type="button"
            data-testid="add-party-btn"
            disabled={!writable}
            onClick={openCreateParty}
            className="w-full shrink-0 sm:w-auto"
          >
            <Plus aria-hidden="true" className="mr-1.5 size-4" />
            {t('parties.addBtn')}
          </Button>
        </div>

        {parties.length === 0 ? (
          <EmptyState title={t('parties.empty')} />
        ) : (
          <ul data-testid="parties-list" className="flex flex-col gap-2.5">
            {parties.map((party) => {
              const title = displayName(party, locale);
              const altName =
                locale === 'bn' && party.nameBn && party.nameBn !== party.name
                  ? party.name
                  : locale === 'en' && party.nameBn
                    ? party.nameBn
                    : null;
              return (
                <li
                  key={party.id}
                  data-testid={`party-row-${party.id}`}
                  className={cn(
                    'flex flex-col gap-3 rounded-xl border p-3.5 sm:flex-row sm:items-center sm:justify-between',
                    party.isActive
                      ? 'border-slate-200 bg-white'
                      : 'border-slate-200 bg-slate-50 opacity-75',
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <PartyTypeIcon type={party.type} />
                      <span className="font-medium text-slate-900">{title}</span>
                      {altName && <span className="text-xs text-slate-500">({altName})</span>}
                      <span
                        data-testid={`party-type-${party.id}`}
                        className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700"
                      >
                        {t(`parties.types.${party.type}`)}
                      </span>
                      <span
                        data-testid={`party-status-${party.id}`}
                        className={cn(
                          'rounded-full px-2 py-0.5 text-xs font-medium',
                          party.isActive
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-700',
                        )}
                      >
                        {party.isActive
                          ? tSettings('badges.active')
                          : tSettings('badges.inactive')}
                      </span>
                    </div>

                    {(party.mobile || party.address || party.notes) && (
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-600">
                        {party.mobile && <span className="tabular-nums">{party.mobile}</span>}
                        {party.address && <span>{party.address}</span>}
                        {party.notes && <span className="text-slate-500">{party.notes}</span>}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!writable}
                      data-testid={`edit-party-${party.id}`}
                      onClick={() => openEditParty(party)}
                      className="min-h-11"
                    >
                      <Pencil aria-hidden="true" className="mr-1.5 size-3.5" />
                      {tSettings('actions.edit')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!writable || togglingId === party.id}
                      data-testid={`toggle-party-${party.id}`}
                      onClick={() => handleTogglePartyActive(party)}
                      className="min-h-11"
                    >
                      <Power aria-hidden="true" className="mr-1.5 size-3.5" />
                      {party.isActive
                        ? tSettings('actions.deactivate')
                        : tSettings('actions.activate')}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <BottomSheet
        open={sheet.mode !== 'closed'}
        onClose={() => {
          if (!partyPending) setSheet({ mode: 'closed' });
        }}
        title={sheet.mode === 'edit' ? t('parties.sheetEdit') : t('parties.sheetCreate')}
        closeLabel={tSettings('actions.close')}
      >
        <form onSubmit={handlePartySubmit} className="flex flex-col gap-3.5 pb-2">
          {formErr && (
            <div
              role="alert"
              data-testid="party-form-error"
              className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900"
            >
              {formErr}
            </div>
          )}

          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-800">
            <span>{t('parties.fields.type')}</span>
            <select
              data-testid="party-type-select"
              value={partyType}
              onChange={(e) => setPartyType(e.target.value as PartyType)}
              className="h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              {PARTY_TYPE_LIST.map((pt) => (
                <option key={pt} value={pt}>
                  {t(`parties.types.${pt}`)}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-800">
            <span>{t('parties.fields.name')}</span>
            <Input
              data-testid="party-name-input"
              value={partyName}
              onChange={(e) => setPartyName(e.target.value)}
              placeholder={t('parties.fields.namePlaceholder')}
              maxLength={120}
              required
              aria-invalid={Boolean(resolveFieldErr('name'))}
            />
            {resolveFieldErr('name') && (
              <span className="text-xs text-expense">{resolveFieldErr('name')}</span>
            )}
          </label>

          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-800">
            <span>{t('parties.fields.nameBn')}</span>
            <Input
              data-testid="party-name-bn-input"
              value={partyNameBn}
              onChange={(e) => setPartyNameBn(e.target.value)}
              placeholder={t('parties.fields.nameBnPlaceholder')}
              maxLength={120}
            />
          </label>

          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-800">
            <span>{t('parties.fields.mobile')}</span>
            <Input
              data-testid="party-mobile-input"
              inputMode="tel"
              value={partyMobile}
              onChange={(e) => setPartyMobile(e.target.value)}
              placeholder={t('parties.fields.mobilePlaceholder')}
              maxLength={30}
              aria-invalid={Boolean(resolveFieldErr('mobile'))}
            />
            {resolveFieldErr('mobile') && (
              <span className="text-xs text-expense">{resolveFieldErr('mobile')}</span>
            )}
          </label>

          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-800">
            <span>{t('parties.fields.address')}</span>
            <Input
              data-testid="party-address-input"
              value={partyAddress}
              onChange={(e) => setPartyAddress(e.target.value)}
              placeholder={t('parties.fields.addressPlaceholder')}
              maxLength={300}
            />
          </label>

          <label className="flex flex-col gap-1.5 text-sm font-medium text-slate-800">
            <span>{t('parties.fields.notes')}</span>
            <Input
              data-testid="party-notes-input"
              value={partyNotes}
              onChange={(e) => setPartyNotes(e.target.value)}
              placeholder={t('parties.fields.notesPlaceholder')}
              maxLength={500}
            />
          </label>

          <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={partyPending}
              onClick={() => setSheet({ mode: 'closed' })}
              className="min-h-11"
            >
              {tSettings('actions.cancel')}
            </Button>
            <Button
              type="submit"
              data-testid="party-submit-btn"
              disabled={partyPending}
              className="min-h-12"
            >
              {partyPending ? tSettings('actions.saving') : tSettings('actions.save')}
            </Button>
          </div>
        </form>
      </BottomSheet>
    </div>
  );
}

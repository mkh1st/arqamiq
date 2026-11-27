'use client';

import { Pencil, Plus, Power } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import { cn } from '@/lib/utils';
import {
  createHeadAction,
  createSubtypeAction,
  toggleHeadActiveAction,
  toggleSubtypeActiveAction,
  updateHeadAction,
  updateSubtypeAction,
} from '@/server/settings/actions';
import type {
  FundSettingsDto,
  HeadSettingsDto,
  SettingsErrorCode,
  SubtypeSettingsDto,
} from '@/server/settings/service';
import { resolveFieldError, validateCodeClient, validateNameClient } from './settings-helpers';

type HeadSheetState =
  | { mode: 'closed' }
  | { mode: 'create' }
  | { mode: 'edit'; head: HeadSettingsDto };

type SubtypeSheetState =
  | { mode: 'closed' }
  | { mode: 'create'; head: HeadSettingsDto }
  | { mode: 'edit'; head: HeadSettingsDto; subtype: SubtypeSettingsDto };

function sortHeads(list: HeadSettingsDto[]): HeadSettingsDto[] {
  return [...list].sort(
    (a, b) => Number(b.isActive) - Number(a.isActive) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code),
  );
}

function sortSubtypes(list: SubtypeSettingsDto[]): SubtypeSettingsDto[] {
  return [...list].sort(
    (a, b) => Number(b.isActive) - Number(a.isActive) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code),
  );
}

export function HeadsTab({
  slug,
  locale,
  writable,
  funds,
  heads,
  setHeads,
  formatErr,
  onSuccess,
  onError,
}: {
  slug: string;
  locale: 'bn' | 'en';
  writable: boolean;
  funds: FundSettingsDto[];
  heads: HeadSettingsDto[];
  setHeads: Dispatch<SetStateAction<HeadSettingsDto[]>>;
  formatErr: (code: SettingsErrorCode) => string;
  onSuccess: (text: string) => void;
  onError: (code: SettingsErrorCode) => void;
}) {
  const t = useTranslations('settings');

  const [kindFilter, setKindFilter] = useState<'income' | 'expense'>('income');

  // Head form state
  const [headSheet, setHeadSheet] = useState<HeadSheetState>({ mode: 'closed' });
  const [hKind, setHKind] = useState<'income' | 'expense'>('income');
  const [hCode, setHCode] = useState('');
  const [hName, setHName] = useState('');
  const [hNameBn, setHNameBn] = useState('');
  const [hScope, setHScope] = useState<'global' | 'fund'>('global');
  const [hFundIds, setHFundIds] = useState<string[]>([]);
  const [hPending, setHPending] = useState(false);
  const [hFormErr, setHFormErr] = useState<string | null>(null);
  const [hFieldErrs, setHFieldErrs] = useState<Record<string, string[]> | undefined>();

  // Subtype form state
  const [subSheet, setSubSheet] = useState<SubtypeSheetState>({ mode: 'closed' });
  const [sCode, setSCode] = useState('');
  const [sName, setSName] = useState('');
  const [sNameBn, setSNameBn] = useState('');
  const [sPending, setSPending] = useState(false);
  const [sFormErr, setSFormErr] = useState<string | null>(null);
  const [sFieldErrs, setSFieldErrs] = useState<Record<string, string[]> | undefined>();

  const [togglingId, setTogglingId] = useState<string | null>(null);

  const visibleHeads = heads.filter((h) => h.kind === kindFilter);

  const openCreateHead = () => {
    setHKind(kindFilter);
    setHCode('');
    setHName('');
    setHNameBn('');
    setHScope('global');
    setHFundIds([]);
    setHFormErr(null);
    setHFieldErrs(undefined);
    setHeadSheet({ mode: 'create' });
  };

  const openEditHead = (head: HeadSettingsDto) => {
    setHKind(head.kind);
    setHCode(head.code);
    setHName(head.name);
    setHNameBn(head.nameBn ?? '');
    setHScope(head.scope);
    setHFundIds(head.allowedFundIds);
    setHFormErr(null);
    setHFieldErrs(undefined);
    setHeadSheet({ mode: 'edit', head });
  };

  const toggleFundCheck = (fundId: string) => {
    setHFundIds((prev) => (prev.includes(fundId) ? prev.filter((id) => id !== fundId) : [...prev, fundId]));
  };

  const handleHeadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (hPending || headSheet.mode === 'closed') return;

    const clientErrs: Record<string, string[]> = {};
    if (headSheet.mode === 'create') {
      const codeErr = validateCodeClient(hCode);
      if (codeErr) clientErrs.code = [codeErr];
    }
    const nameErr = validateNameClient(hName);
    if (nameErr) clientErrs.name = [nameErr];
    if (hScope === 'fund' && hFundIds.length === 0) {
      clientErrs.fundIds = ['fundScopeRequired'];
    }
    if (Object.keys(clientErrs).length > 0) {
      setHFieldErrs(clientErrs);
      setHFormErr(formatErr('INVALID_INPUT'));
      return;
    }

    setHPending(true);
    setHFormErr(null);
    setHFieldErrs(undefined);

    const res =
      headSheet.mode === 'create'
        ? await createHeadAction(slug, {
            kind: hKind,
            code: hCode,
            name: hName,
            nameBn: hNameBn,
            scope: hScope,
            fundIds: hScope === 'fund' ? hFundIds : [],
          })
        : await updateHeadAction(slug, {
            id: headSheet.head.id,
            name: hName,
            nameBn: hNameBn,
            scope: hScope,
            fundIds: hScope === 'fund' ? hFundIds : [],
          });

    setHPending(false);

    if (!res.ok) {
      setHFieldErrs(res.fieldErrors);
      setHFormErr(formatErr(res.code));
      return;
    }

    setHeads((prev) => {
      const exists = prev.some((h) => h.id === res.data.id);
      const next = exists ? prev.map((h) => (h.id === res.data.id ? res.data : h)) : [...prev, res.data];
      return sortHeads(next);
    });
    setKindFilter(res.data.kind);
    const msg = headSheet.mode === 'create' ? t('heads.savedCreated') : t('heads.savedUpdated');
    setHeadSheet({ mode: 'closed' });
    onSuccess(msg);
  };

  const handleToggleHeadActive = async (head: HeadSettingsDto) => {
    if (!writable || togglingId) return;
    setTogglingId(head.id);
    const res = await toggleHeadActiveAction(slug, { id: head.id, isActive: !head.isActive });
    setTogglingId(null);
    if (!res.ok) {
      onError(res.code);
      return;
    }
    setHeads((prev) => sortHeads(prev.map((h) => (h.id === res.data.id ? res.data : h))));
    onSuccess(res.data.isActive ? t('heads.savedActivated') : t('heads.savedDeactivated'));
  };

  const openCreateSubtype = (head: HeadSettingsDto) => {
    setSCode('');
    setSName('');
    setSNameBn('');
    setSFormErr(null);
    setSFieldErrs(undefined);
    setSubSheet({ mode: 'create', head });
  };

  const openEditSubtype = (head: HeadSettingsDto, subtype: SubtypeSettingsDto) => {
    setSCode(subtype.code);
    setSName(subtype.name);
    setSNameBn(subtype.nameBn ?? '');
    setSFormErr(null);
    setSFieldErrs(undefined);
    setSubSheet({ mode: 'edit', head, subtype });
  };

  const handleSubtypeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sPending || subSheet.mode === 'closed') return;

    const clientErrs: Record<string, string[]> = {};
    if (subSheet.mode === 'create') {
      const codeErr = validateCodeClient(sCode);
      if (codeErr) clientErrs.code = [codeErr];
    }
    const nameErr = validateNameClient(sName);
    if (nameErr) clientErrs.name = [nameErr];
    if (Object.keys(clientErrs).length > 0) {
      setSFieldErrs(clientErrs);
      setSFormErr(formatErr('INVALID_INPUT'));
      return;
    }

    setSPending(true);
    setSFormErr(null);
    setSFieldErrs(undefined);

    const res =
      subSheet.mode === 'create'
        ? await createSubtypeAction(slug, {
            headId: subSheet.head.id,
            code: sCode,
            name: sName,
            nameBn: sNameBn,
          })
        : await updateSubtypeAction(slug, {
            id: subSheet.subtype.id,
            name: sName,
            nameBn: sNameBn,
          });

    setSPending(false);

    if (!res.ok) {
      setSFieldErrs(res.fieldErrors);
      setSFormErr(formatErr(res.code));
      return;
    }

    setHeads((prev) =>
      prev.map((h) => {
        if (h.id !== res.data.headId) return h;
        const exists = h.subtypes.some((s) => s.id === res.data.id);
        const nextSubs = exists
          ? h.subtypes.map((s) => (s.id === res.data.id ? res.data : s))
          : [...h.subtypes, res.data];
        return { ...h, subtypes: sortSubtypes(nextSubs) };
      }),
    );

    const msg = subSheet.mode === 'create' ? t('subtypes.savedCreated') : t('subtypes.savedUpdated');
    setSubSheet({ mode: 'closed' });
    onSuccess(msg);
  };

  const handleToggleSubtypeActive = async (subtype: SubtypeSettingsDto) => {
    if (!writable || togglingId) return;
    setTogglingId(subtype.id);
    const res = await toggleSubtypeActiveAction(slug, { id: subtype.id, isActive: !subtype.isActive });
    setTogglingId(null);
    if (!res.ok) {
      onError(res.code);
      return;
    }
    setHeads((prev) =>
      prev.map((h) =>
        h.id === res.data.headId
          ? { ...h, subtypes: sortSubtypes(h.subtypes.map((s) => (s.id === res.data.id ? res.data : s))) }
          : h,
      ),
    );
    onSuccess(res.data.isActive ? t('subtypes.savedActivated') : t('subtypes.savedDeactivated'));
  };

  return (
    <section className="flex flex-col gap-4" aria-label={t('tabs.heads')}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div role="group" aria-label={t('heads.kindLabel')} className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-200 bg-slate-100 p-1">
          {(['income', 'expense'] as const).map((k) => {
            const active = kindFilter === k;
            return (
              <button
                key={k}
                type="button"
                aria-pressed={active}
                data-testid={`heads-filter-${k}`}
                onClick={() => setKindFilter(k)}
                className={cn(
                  'min-h-11 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                  active ? 'bg-white font-semibold text-brand shadow-xs' : 'text-slate-600 hover:text-slate-900',
                )}
              >
                {k === 'income' ? t('heads.incomeFilter') : t('heads.expenseFilter')}
              </button>
            );
          })}
        </div>

        <Button
          type="button"
          size="lg"
          disabled={!writable}
          data-testid="add-head-btn"
          onClick={openCreateHead}
          className="w-full sm:w-auto"
        >
          <Plus aria-hidden="true" className="size-4" />
          <span>{t('actions.addHead')}</span>
        </Button>
      </div>

      {visibleHeads.length === 0 ? (
        <EmptyState title={t('heads.empty')} />
      ) : (
        <ul className="flex flex-col gap-3" data-testid="heads-list">
          {visibleHeads.map((head) => (
            <li
              key={head.id}
              data-testid={`head-card-${head.code}`}
              className={cn(
                'flex flex-col gap-3 rounded-2xl border bg-white p-4 shadow-2xs',
                head.isActive ? 'border-slate-200' : 'border-slate-200 bg-slate-50/70 opacity-80',
              )}
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-semibold text-slate-900">{displayName(head, locale)}</span>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
                      {head.code}
                    </span>
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                      {head.scope === 'global'
                        ? t('badges.globalScope')
                        : head.allowedFundIds
                            .map((fid) => funds.find((f) => f.id === fid)?.code)
                            .filter(Boolean)
                            .join(', ') || t('badges.fundScope', { count: head.allowedFundIds.length })}
                    </span>
                    <span
                      data-testid={`head-status-${head.code}`}
                      className={cn(
                        'rounded-full px-2.5 py-0.5 text-xs font-medium',
                        head.isActive ? 'bg-emerald-100 text-emerald-900' : 'bg-slate-200 text-slate-700',
                      )}
                    >
                      {head.isActive ? t('badges.active') : t('badges.inactive')}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!writable}
                    data-testid={`edit-head-${head.code}`}
                    onClick={() => openEditHead(head)}
                    className="flex-1 sm:flex-none"
                  >
                    <Pencil aria-hidden="true" className="size-4" />
                    <span>{t('actions.edit')}</span>
                  </Button>
                  <Button
                    type="button"
                    variant={head.isActive ? 'outline' : 'secondary'}
                    disabled={!writable || togglingId === head.id}
                    data-testid={`toggle-head-${head.code}`}
                    onClick={() => handleToggleHeadActive(head)}
                    className="flex-1 sm:flex-none"
                  >
                    <Power aria-hidden="true" className="size-4" />
                    <span>{head.isActive ? t('actions.deactivate') : t('actions.activate')}</span>
                  </Button>
                </div>
              </div>

              {/* Sub-types section */}
              <div className="flex flex-col gap-2 border-t border-slate-100 pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-600">
                    {head.subtypes.length === 0 ? t('heads.subtypesEmpty') : `${head.subtypes.length}`}
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={!writable}
                    data-testid={`add-subtype-${head.code}`}
                    onClick={() => openCreateSubtype(head)}
                  >
                    <Plus aria-hidden="true" className="size-4" />
                    <span>{t('actions.addSubtype')}</span>
                  </Button>
                </div>

                {head.subtypes.length > 0 && (
                  <ul className="flex flex-col gap-2">
                    {head.subtypes.map((sub) => (
                      <li
                        key={sub.id}
                        data-testid={`subtype-row-${head.code}-${sub.code}`}
                        className={cn(
                          'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2',
                          !sub.isActive && 'opacity-70',
                        )}
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-slate-800">{displayName(sub, locale)}</span>
                          <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                            {sub.code}
                          </span>
                          {!sub.isActive && (
                            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                              {t('badges.inactive')}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            disabled={!writable}
                            aria-label={`${t('actions.edit')} ${displayName(sub, locale)}`}
                            data-testid={`edit-subtype-${sub.code}`}
                            onClick={() => openEditSubtype(head, sub)}
                          >
                            <Pencil aria-hidden="true" className="size-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            disabled={!writable || togglingId === sub.id}
                            data-testid={`toggle-subtype-${sub.code}`}
                            onClick={() => handleToggleSubtypeActive(sub)}
                          >
                            <Power aria-hidden="true" className="size-4" />
                            <span>{sub.isActive ? t('actions.deactivate') : t('actions.activate')}</span>
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* Head create/edit BottomSheet */}
      <BottomSheet
        open={headSheet.mode !== 'closed'}
        onClose={() => !hPending && setHeadSheet({ mode: 'closed' })}
        title={headSheet.mode === 'create' ? t('heads.sheetCreate') : t('heads.sheetEdit')}
        closeLabel={t('actions.close')}
      >
        <form onSubmit={handleHeadSubmit} className="flex flex-col gap-4 pb-2">
          {hFormErr && (
            <div role="alert" data-testid="head-form-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              {hFormErr}
            </div>
          )}

          {headSheet.mode === 'create' && (
            <>
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium text-slate-800">{t('heads.kindLabel')}</span>
                <div className="grid grid-cols-2 gap-2">
                  {(['income', 'expense'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      data-testid={`head-kind-${k}`}
                      onClick={() => setHKind(k)}
                      className={cn(
                        'min-h-11 rounded-lg border px-3 text-sm font-medium transition-colors',
                        hKind === k
                          ? 'border-brand bg-brand-soft text-brand'
                          : 'border-slate-300 bg-white text-slate-700',
                      )}
                    >
                      {k === 'income' ? t('heads.kindIncome') : t('heads.kindExpense')}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="head-code" className="text-sm font-medium text-slate-800">
                  {t('heads.codeLabel')}
                </label>
                <Input
                  id="head-code"
                  name="code"
                  value={hCode}
                  onChange={(e) => setHCode(e.target.value)}
                  placeholder="TUITION"
                  aria-invalid={Boolean(hFieldErrs?.code)}
                  required
                />
                <p className="text-xs text-slate-600">{t('heads.codeHint')}</p>
                {resolveFieldError(hFieldErrs, 'code', (k) => t(`fieldErrors.${k}`)) && (
                  <p className="text-xs text-rose-700">{resolveFieldError(hFieldErrs, 'code', (k) => t(`fieldErrors.${k}`))}</p>
                )}
              </div>
            </>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor="head-name" className="text-sm font-medium text-slate-800">
              {t('heads.nameLabel')}
            </label>
            <Input
              id="head-name"
              name="name"
              value={hName}
              onChange={(e) => setHName(e.target.value)}
              aria-invalid={Boolean(hFieldErrs?.name)}
              required
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="head-name-bn" className="text-sm font-medium text-slate-800">
              {t('heads.nameBnLabel')}
            </label>
            <Input
              id="head-name-bn"
              name="nameBn"
              value={hNameBn}
              onChange={(e) => setHNameBn(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-slate-800">{t('heads.scopeLabel')}</span>
            <div className="grid grid-cols-2 gap-2">
              {(['global', 'fund'] as const).map((sc) => (
                <button
                  key={sc}
                  type="button"
                  data-testid={`head-scope-${sc}`}
                  onClick={() => setHScope(sc)}
                  className={cn(
                    'min-h-11 rounded-lg border px-3 text-sm font-medium transition-colors',
                    hScope === sc
                      ? 'border-brand bg-brand-soft text-brand'
                      : 'border-slate-300 bg-white text-slate-700',
                  )}
                >
                  {sc === 'global' ? t('heads.scopeGlobal') : t('heads.scopeFund')}
                </button>
              ))}
            </div>

            {hScope === 'fund' && (
              <div className="mt-1 flex flex-col gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <span className="text-xs font-medium text-slate-700">{t('heads.fundIdsLabel')}</span>
                {funds.map((f) => (
                  <label key={f.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-white">
                    <input
                      type="checkbox"
                      checked={hFundIds.includes(f.id)}
                      onChange={() => toggleFundCheck(f.id)}
                      className="size-5 rounded border-slate-300 accent-brand"
                    />
                    <span className="text-sm text-slate-800">
                      {displayName(f, locale)} ({f.code})
                    </span>
                  </label>
                ))}
                {resolveFieldError(hFieldErrs, 'fundIds', (k) => t(`fieldErrors.${k}`)) && (
                  <p className="text-xs text-rose-700">{resolveFieldError(hFieldErrs, 'fundIds', (k) => t(`fieldErrors.${k}`))}</p>
                )}
              </div>
            )}
          </div>

          <div className="flex gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={hPending}
              onClick={() => setHeadSheet({ mode: 'closed' })}
              className="flex-1"
            >
              {t('actions.cancel')}
            </Button>
            <Button type="submit" size="lg" disabled={hPending || !writable} data-testid="head-save-btn" className="flex-1">
              {hPending ? t('actions.saving') : t('actions.save')}
            </Button>
          </div>
        </form>
      </BottomSheet>

      {/* Sub-type create/edit BottomSheet */}
      <BottomSheet
        open={subSheet.mode !== 'closed'}
        onClose={() => !sPending && setSubSheet({ mode: 'closed' })}
        title={subSheet.mode === 'create' ? t('subtypes.sheetCreate') : t('subtypes.sheetEdit')}
        closeLabel={t('actions.close')}
      >
        <form onSubmit={handleSubtypeSubmit} className="flex flex-col gap-4 pb-2">
          {sFormErr && (
            <div role="alert" data-testid="subtype-form-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              {sFormErr}
            </div>
          )}

          {subSheet.mode !== 'closed' && (
            <div className="rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-700">
              <span className="font-medium">{t('subtypes.parentHeadLabel')}:</span> {displayName(subSheet.head, locale)}
            </div>
          )}

          {subSheet.mode === 'create' && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="subtype-code" className="text-sm font-medium text-slate-800">
                {t('subtypes.codeLabel')}
              </label>
              <Input
                id="subtype-code"
                name="code"
                value={sCode}
                onChange={(e) => setSCode(e.target.value)}
                placeholder="MONTHLY"
                aria-invalid={Boolean(sFieldErrs?.code)}
                required
              />
              <p className="text-xs text-slate-600">{t('subtypes.codeHint')}</p>
              {resolveFieldError(sFieldErrs, 'code', (k) => t(`fieldErrors.${k}`)) && (
                <p className="text-xs text-rose-700">{resolveFieldError(sFieldErrs, 'code', (k) => t(`fieldErrors.${k}`))}</p>
              )}
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor="subtype-name" className="text-sm font-medium text-slate-800">
              {t('subtypes.nameLabel')}
            </label>
            <Input
              id="subtype-name"
              name="name"
              value={sName}
              onChange={(e) => setSName(e.target.value)}
              aria-invalid={Boolean(sFieldErrs?.name)}
              required
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="subtype-name-bn" className="text-sm font-medium text-slate-800">
              {t('subtypes.nameBnLabel')}
            </label>
            <Input
              id="subtype-name-bn"
              name="nameBn"
              value={sNameBn}
              onChange={(e) => setSNameBn(e.target.value)}
            />
          </div>

          <div className="flex gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={sPending}
              onClick={() => setSubSheet({ mode: 'closed' })}
              className="flex-1"
            >
              {t('actions.cancel')}
            </Button>
            <Button type="submit" size="lg" disabled={sPending || !writable} data-testid="subtype-save-btn" className="flex-1">
              {sPending ? t('actions.saving') : t('actions.save')}
            </Button>
          </div>
        </form>
      </BottomSheet>
    </section>
  );
}

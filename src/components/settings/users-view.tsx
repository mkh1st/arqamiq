'use client';

import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  ListChecks,
  MessageCircle,
  Share2,
  Shield,
  UserPlus,
  UserX,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { BrandMark } from '@/components/layout/brand-mark';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/states';
import { displayName } from '@/lib/display-name';
import { formatInviteMessage, resolveApkDownloadUrl, resolveLoginUrl } from '@/lib/invite-message';
import { formatTaka } from '@/lib/money';
import { cn } from '@/lib/utils';
import { buildWhatsappLink, normalizeWhatsappPhone } from '@/lib/whatsapp';
import {
  addMemberAction,
  cancelPendingTransferAction,
  changeMemberRoleAction,
  resetMemberPasswordAction,
  setMemberActiveAction,
  updateMemberHeadScopesAction,
} from '@/server/settings/user-actions';
import type {
  MemberDto,
  PendingRestrictedTransferDto,
  UsersSettingsDataDto,
  UserSettingsErrorCode,
} from '@/server/settings/users';

const ROLES = ['inst_admin', 'cashier', 'collector'] as const;
const USER_EXTRA_CODES = new Set<string>([
  'ALREADY_MEMBER',
  'ALREADY_INVITED',
  'LAST_ACTIVE_ADMIN',
  'INVITE_PENDING',
  'SELF_RESET_FORBIDDEN',
  'RATE_LIMITED',
  'NAME_REQUIRED',
]);

export function UsersView({
  slug,
  locale,
  initialData,
}: {
  slug: string;
  locale: 'bn' | 'en';
  initialData: UsersSettingsDataDto;
}) {
  const t = useTranslations('settings.users');
  const tSettings = useTranslations('settings');
  const tTenant = useTranslations('tenant');
  const tLedgerErr = useTranslations('errors.ledger');
  const router = useRouter();

  const [members, setMembers] = useState<MemberDto[]>(initialData.members);
  const [pendingTransfers, setPendingTransfers] = useState<PendingRestrictedTransferDto[]>(
    initialData.pendingRestrictedTransfers,
  );
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string; adminBlocked?: boolean } | null>(null);
  const [cancellingTransferId, setCancellingTransferId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Add/Invite sheet
  const [addOpen, setAddOpen] = useState(false);
  const [addMobile, setAddMobile] = useState('');
  const [addName, setAddName] = useState('');
  const [addRole, setAddRole] = useState<MemberDto['role']>('cashier');
  const [addHeadIds, setAddHeadIds] = useState<string[]>([]);
  const [addPending, setAddPending] = useState(false);
  const [addErr, setAddErr] = useState<string | null>(null);
  const [addFieldErrs, setAddFieldErrs] = useState<Record<string, string[]> | undefined>();

  // Role change sheet
  const [roleTarget, setRoleTarget] = useState<MemberDto | null>(null);
  const [nextRole, setNextRole] = useState<MemberDto['role']>('cashier');
  const [rolePending, setRolePending] = useState(false);
  const [roleErr, setRoleErr] = useState<{ text: string; adminBlocked?: boolean } | null>(null);

  // Collector scopes sheet
  const [scopeTarget, setScopeTarget] = useState<MemberDto | null>(null);
  const [scopeHeadIds, setScopeHeadIds] = useState<string[]>([]);
  const [scopePending, setScopePending] = useState(false);
  const [scopeErr, setScopeErr] = useState<string | null>(null);

  // Password reset confirmation & one-time temp password sheet
  const [resetTarget, setResetTarget] = useState<MemberDto | null>(null);
  const [resetPending, setResetPending] = useState(false);
  const [resetErr, setResetErr] = useState<string | null>(null);
  const [tempPwInfo, setTempPwInfo] = useState<{
    name: string;
    password: string;
    login?: string | null;
    waHref?: string;
    waPhone?: string | null;
    loginUrl?: string;
  } | null>(null);
  const [inviteStatus, setInviteStatus] = useState<'inviteCopied' | 'inviteFailed' | null>(null);
  const [waOpenedPhone, setWaOpenedPhone] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const writable = initialData.writable;
  const activeHeads = initialData.incomeHeads.filter((h) => h.isActive);

  const formatErr = (code: UserSettingsErrorCode) =>
    USER_EXTRA_CODES.has(code) ? t(`errors.${code}`) : tLedgerErr(code);

  const toggleHeadSelection = (list: string[], setList: (v: string[]) => void, id: string) => {
    setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const handleOpenAdd = () => {
    setAddMobile('');
    setAddName('');
    setAddRole('cashier');
    setAddHeadIds([]);
    setAddErr(null);
    setAddFieldErrs(undefined);
    setAddOpen(true);
  };

  const buildInvitePayload = (info: { name: string; login: string; password?: string }) => {
    const origin = window.location.origin;
    const apk = resolveApkDownloadUrl(initialData.inviteSettings.apkDownloadUrl, origin);
    const loginUrl = resolveLoginUrl(locale, origin);
    let text: string;
    if (info.password) {
      const values = {
        name: info.name,
        login: info.login,
        credential: info.password,
        apk,
        loginUrl,
      };
      const fallback = t('tempPasswordSheet.inviteMessage', values);
      const template =
        locale === 'bn'
          ? initialData.inviteSettings.inviteMessageBn
          : initialData.inviteSettings.inviteMessageEn;
      text = formatInviteMessage({ template, fallback, values });
      if (!text.includes(loginUrl)) {
        text = `${loginUrl}\n\n${text}`;
      }
    } else {
      text = t('tempPasswordSheet.existingInviteMessage', {
        name: info.name,
        loginUrl,
        apk,
      });
    }
    const wa = buildWhatsappLink({ phone: info.login, text, maxChars: 1000, maxEncodedLen: 3000 });
    return { text, wa, loginUrl, apk };
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addPending) return;
    setAddPending(true);
    setAddErr(null);
    setAddFieldErrs(undefined);

    const res = await addMemberAction(slug, {
      mobile: addMobile,
      name: addName || undefined,
      role: addRole,
      headIds: addRole === 'collector' ? addHeadIds : [],
    });

    setAddPending(false);

    if (!res.ok) {
      setAddFieldErrs(res.fieldErrors);
      setAddErr(formatErr(res.code));
      return;
    }

    const member = res.data.member;
    setMembers((prev) => {
      const exists = prev.some((m) => m.membershipId === member.membershipId);
      return exists ? prev.map((m) => (m.membershipId === member.membershipId ? member : m)) : [...prev, member];
    });
    setAddOpen(false);
    router.refresh();

    if (res.data.mode === 'created') {
      setCopied(false);
      setInviteStatus(null);
      const payload = member.mobile
        ? buildInvitePayload({ name: member.name, login: member.mobile, password: res.data.tempPassword })
        : null;
      if (payload?.wa.phone) {
        window.open(payload.wa.href, '_blank', 'noopener,noreferrer');
        setWaOpenedPhone(payload.wa.phone);
      } else {
        setWaOpenedPhone(null);
      }
      setTempPwInfo({
        name: member.name,
        password: res.data.tempPassword,
        login: member.mobile,
        waHref: payload?.wa.href,
        waPhone: payload?.wa.phone ?? null,
        loginUrl: payload?.loginUrl,
      });
      setBanner({ kind: 'success', text: t('messages.created') });
    } else {
      if (member.mobile && normalizeWhatsappPhone(member.mobile)) {
        const payload = buildInvitePayload({ name: member.name, login: member.mobile });
        if (payload.wa.phone) {
          window.open(payload.wa.href, '_blank', 'noopener,noreferrer');
        }
      }
      setBanner({ kind: 'success', text: t('messages.invited') });
    }
  };

  const handleRoleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (rolePending || !roleTarget) return;
    setRolePending(true);
    setRoleErr(null);

    const res = await changeMemberRoleAction(slug, { membershipId: roleTarget.membershipId, role: nextRole });
    setRolePending(false);

    if (!res.ok) {
      setRoleErr({ text: formatErr(res.code), adminBlocked: res.code === 'ADMIN_CHANGE_BLOCKED' });
      if (res.code === 'ADMIN_CHANGE_BLOCKED') {
        setBanner({ kind: 'error', text: formatErr(res.code), adminBlocked: true });
      }
      return;
    }

    setMembers((prev) => prev.map((m) => (m.membershipId === res.data.membershipId ? res.data : m)));
    setRoleTarget(null);
    setBanner({ kind: 'success', text: t('messages.roleUpdated') });
    router.refresh();
  };

  const handleToggleActive = async (member: MemberDto) => {
    if (!writable || togglingId) return;
    const nextActive = member.status !== 'active';
    setTogglingId(member.membershipId);
    const res = await setMemberActiveAction(slug, { membershipId: member.membershipId, active: nextActive });
    setTogglingId(null);

    if (!res.ok) {
      setBanner({
        kind: 'error',
        text: formatErr(res.code),
        adminBlocked: res.code === 'ADMIN_CHANGE_BLOCKED',
      });
      return;
    }

    setMembers((prev) => prev.map((m) => (m.membershipId === res.data.membershipId ? res.data : m)));
    setBanner({
      kind: 'success',
      text: res.data.status === 'active' ? t('messages.enabled') : t('messages.disabled'),
    });
    router.refresh();
  };

  const handleScopesSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (scopePending || !scopeTarget) return;
    setScopePending(true);
    setScopeErr(null);

    const res = await updateMemberHeadScopesAction(slug, {
      membershipId: scopeTarget.membershipId,
      headIds: scopeHeadIds,
    });
    setScopePending(false);

    if (!res.ok) {
      setScopeErr(formatErr(res.code));
      return;
    }

    setMembers((prev) => prev.map((m) => (m.membershipId === res.data.membershipId ? res.data : m)));
    setScopeTarget(null);
    setBanner({ kind: 'success', text: t('messages.scopesUpdated') });
    router.refresh();
  };

  const handleResetConfirm = async () => {
    if (resetPending || !resetTarget) return;
    setResetPending(true);
    setResetErr(null);

    const res = await resetMemberPasswordAction(slug, { membershipId: resetTarget.membershipId });
    setResetPending(false);

    if (!res.ok) {
      setResetErr(formatErr(res.code));
      return;
    }

    const name = resetTarget.name;
    setResetTarget(null);
    setCopied(false);
    setWaOpenedPhone(null);
    setTempPwInfo({ name, password: res.data.tempPassword });
    setBanner({ kind: 'success', text: t('messages.passwordReset') });
  };

  const handleCancelPendingTransfer = async (transferId: string) => {
    if (cancellingTransferId) return;
    setCancellingTransferId(transferId);
    const res = await cancelPendingTransferAction(slug, transferId);
    setCancellingTransferId(null);

    if (!res.ok) {
      setBanner({ kind: 'error', text: formatErr(res.code) });
      return;
    }

    setPendingTransfers((prev) => prev.filter((pt) => pt.id !== transferId));
    setRoleErr(null);
    setBanner({ kind: 'success', text: t('blockedBanner.cancelled') });
    router.refresh();
  };

  const handleCopyTempPw = async () => {
    if (!tempPwInfo) return;
    try {
      await navigator.clipboard.writeText(tempPwInfo.password);
      setCopied(true);
    } catch {
      /* clipboard permission optional */
    }
  };

  async function handleShareInvite(copyOnly = false) {
    if (!tempPwInfo?.login) return;
    setInviteStatus(null);
    const { text } = buildInvitePayload({
      name: tempPwInfo.name,
      login: tempPwInfo.login,
      password: tempPwInfo.password,
    });
    try {
      if (!copyOnly && navigator.share) {
        await navigator.share({ text });
        return;
      }
      await navigator.clipboard.writeText(text);
      setInviteStatus('inviteCopied');
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setInviteStatus('inviteFailed');
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {!writable && (
        <div
          role="status"
          data-testid="users-readonly-notice"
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
            data-testid="users-status-banner"
            className={cn(
              'flex flex-col gap-2.5 rounded-xl border p-3.5 text-sm',
              banner.kind === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900',
            )}
          >
            <div className="flex items-start gap-2.5">
              {banner.kind === 'error' ? (
                <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-expense" />
              ) : (
                <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-income" />
              )}
              <span>{banner.text}</span>
            </div>

            {banner.adminBlocked && pendingTransfers.length > 0 && (
              <div data-testid="admin-blocked-cancel-box" className="flex flex-col gap-2 border-t border-rose-200 pt-2.5">
                {pendingTransfers.map((pt) => (
                  <div key={pt.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white p-2.5">
                    <div className="text-xs text-slate-700">
                      <span className="font-semibold">
                        {displayName({ name: pt.fromFundName, nameBn: pt.fromFundNameBn }, locale)}
                      </span>{' '}
                      · <span className="tabular-nums">{formatTaka(pt.amount, locale)}</span>
                    </div>
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={!writable || cancellingTransferId === pt.id}
                      data-testid={`cancel-pending-transfer-${pt.id}`}
                      onClick={() => handleCancelPendingTransfer(pt.id)}
                    >
                      {cancellingTransferId === pt.id
                        ? t('blockedBanner.cancelling')
                        : t('blockedBanner.cancelBtn', { code: pt.fromFundCode })}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex justify-end">
        <Button
          type="button"
          size="lg"
          disabled={!writable}
          data-testid="add-member-btn"
          onClick={handleOpenAdd}
          className="w-full sm:w-auto"
        >
          <UserPlus aria-hidden="true" className="size-4" />
          <span>{t('addBtn')}</span>
        </Button>
      </div>

      {pendingTransfers.length > 0 && (
        <div
          role="status"
          data-testid="pending-transfers-notice"
          className="flex flex-col gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-700" />
            <span className="font-medium">{t('blockedBanner.title')}</span>
          </div>
          <div className="flex flex-col gap-2">
            {pendingTransfers.map((pt) => (
              <div key={pt.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white p-2.5">
                <div className="text-xs text-slate-700">
                  <span className="font-semibold">
                    {displayName({ name: pt.fromFundName, nameBn: pt.fromFundNameBn }, locale)}
                  </span>{' '}
                  · <span className="tabular-nums">{formatTaka(pt.amount, locale)}</span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!writable || cancellingTransferId === pt.id}
                  data-testid={`proactive-cancel-transfer-${pt.id}`}
                  onClick={() => handleCancelPendingTransfer(pt.id)}
                >
                  {cancellingTransferId === pt.id
                    ? t('blockedBanner.cancelling')
                    : t('blockedBanner.cancelBtn', { code: pt.fromFundCode })}
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {members.length === 0 ? (
        <EmptyState title={t('empty')} />
      ) : (
        <ul className="flex flex-col gap-3" data-testid="members-list">
          {members.map((m) => {
            const isSelf = m.userId === initialData.currentUserId;
            return (
              <li
                key={m.membershipId}
                data-testid={`member-card-${m.membershipId}`}
                className={cn(
                  'flex flex-col gap-3 rounded-2xl border bg-white p-4 shadow-2xs',
                  m.status === 'active' ? 'border-slate-200' : 'border-slate-200 bg-slate-50/75 opacity-85',
                )}
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold text-slate-900">{m.name}</span>
                      {isSelf && (
                        <span className="rounded-full bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand">
                          {t('youBadge')}
                        </span>
                      )}
                      <span
                        data-testid={`member-role-${m.membershipId}`}
                        className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-800"
                      >
                        {tTenant(`roles.${m.role}`)}
                      </span>
                      <span
                        data-testid={`member-status-${m.membershipId}`}
                        className={cn(
                          'rounded-full px-2.5 py-0.5 text-xs font-medium',
                          m.status === 'active'
                            ? 'bg-emerald-100 text-emerald-900'
                            : m.status === 'invited'
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-slate-200 text-slate-700',
                        )}
                      >
                        {t(`statuses.${m.status}`)}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-sm text-slate-600">
                      {m.mobile ?? m.email ?? ''}
                    </p>
                    {m.role === 'collector' && (
                      <p
                        data-testid={`member-scopes-${m.membershipId}`}
                        className={cn('mt-1 text-xs', m.headIds.length === 0 ? 'text-amber-800' : 'text-slate-600')}
                      >
                        {m.headIds.length === 0
                          ? t('allHeadsWarning')
                          : t('scopesSummary', { count: m.headIds.length })}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!writable}
                    data-testid={`edit-role-${m.membershipId}`}
                    onClick={() => {
                      setRoleTarget(m);
                      setNextRole(m.role);
                      setRoleErr(null);
                    }}
                  >
                    <Shield aria-hidden="true" className="size-4" />
                    <span>{t('actions.changeRole')}</span>
                  </Button>

                  {m.role === 'collector' && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!writable}
                      data-testid={`edit-scopes-${m.membershipId}`}
                      onClick={() => {
                        setScopeTarget(m);
                        setScopeHeadIds(m.headIds);
                        setScopeErr(null);
                      }}
                    >
                      <ListChecks aria-hidden="true" className="size-4" />
                      <span>{t('actions.editScopes')}</span>
                    </Button>
                  )}

                  {m.status !== 'invited' && (
                    <Button
                      type="button"
                      variant={m.status === 'active' ? 'outline' : 'secondary'}
                      disabled={!writable || togglingId === m.membershipId}
                      data-testid={`toggle-member-${m.membershipId}`}
                      onClick={() => handleToggleActive(m)}
                    >
                      <UserX aria-hidden="true" className="size-4" />
                      <span>{m.status === 'active' ? t('actions.disable') : t('actions.enable')}</span>
                    </Button>
                  )}

                  {!isSelf && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!writable}
                      data-testid={`reset-pw-${m.membershipId}`}
                      onClick={() => {
                        setResetTarget(m);
                        setResetErr(null);
                      }}
                    >
                      <KeyRound aria-hidden="true" className="size-4" />
                      <span>{t('actions.resetPassword')}</span>
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Add / Invite Member BottomSheet */}
      <BottomSheet
        open={addOpen}
        onClose={() => !addPending && setAddOpen(false)}
        title={t('addSheet.title')}
        closeLabel={tSettings('actions.close')}
      >
        <form onSubmit={handleAddSubmit} className="flex flex-col gap-4 pb-2">
          {addErr && (
            <div role="alert" data-testid="add-member-error" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              {addErr}
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor="add-member-mobile" className="text-sm font-medium text-slate-800">
              {t('addSheet.mobileLabel')}
            </label>
            <Input
              id="add-member-mobile"
              name="mobile"
              inputMode="tel"
              placeholder="017XXXXXXXX"
              value={addMobile}
              onChange={(e) => setAddMobile(e.target.value)}
              aria-invalid={Boolean(addFieldErrs?.mobile)}
              required
            />
            <p className="text-xs text-slate-600">{t('addSheet.mobileHint')}</p>
            {addFieldErrs?.mobile?.[0] && (
              <p className="text-xs text-rose-700">{t(`fieldErrors.${addFieldErrs.mobile[0]}`)}</p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="add-member-name" className="text-sm font-medium text-slate-800">
              {t('addSheet.nameLabel')}
            </label>
            <Input
              id="add-member-name"
              name="name"
              value={addName}
              onChange={(e) => setAddName(e.target.value)}
              aria-invalid={Boolean(addFieldErrs?.name)}
            />
            <p className="text-xs text-slate-600">{t('addSheet.nameHint')}</p>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-slate-800">{t('addSheet.roleLabel')}</span>
            <div className="grid grid-cols-3 gap-2">
              {ROLES.map((r) => (
                <button
                  key={r}
                  type="button"
                  data-testid={`add-role-${r}`}
                  onClick={() => setAddRole(r)}
                  className={cn(
                    'min-h-11 rounded-lg border px-2 text-xs font-medium transition-colors sm:text-sm',
                    addRole === r ? 'border-brand bg-brand-soft text-brand' : 'border-slate-300 bg-white text-slate-700',
                  )}
                >
                  {tTenant(`roles.${r}`)}
                </button>
              ))}
            </div>
          </div>

          {addRole === 'collector' && (
            <div className="flex flex-col gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <span className="text-xs font-medium text-slate-700">{t('addSheet.scopesLabel')}</span>
              {activeHeads.map((h) => (
                <label key={h.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-white">
                  <input
                    type="checkbox"
                    checked={addHeadIds.includes(h.id)}
                    onChange={() => toggleHeadSelection(addHeadIds, setAddHeadIds, h.id)}
                    className="size-5 rounded border-slate-300 accent-brand"
                  />
                  <span className="text-sm text-slate-800">{displayName(h, locale)}</span>
                </label>
              ))}
            </div>
          )}

          <div className="flex gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={addPending}
              onClick={() => setAddOpen(false)}
              className="flex-1"
            >
              {tSettings('actions.cancel')}
            </Button>
            <Button type="submit" size="lg" disabled={addPending || !writable} data-testid="add-member-submit" className="flex-1">
              {addPending ? tSettings('actions.saving') : t('addSheet.submit')}
            </Button>
          </div>
        </form>
      </BottomSheet>

      {/* Change Role BottomSheet */}
      <BottomSheet
        open={Boolean(roleTarget)}
        onClose={() => !rolePending && setRoleTarget(null)}
        title={t('roleSheet.title')}
        closeLabel={tSettings('actions.close')}
      >
        <form onSubmit={handleRoleSubmit} className="flex flex-col gap-4 pb-2">
          {roleErr && (
            <div role="alert" data-testid="role-form-error" className="flex flex-col gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              <span>{roleErr.text}</span>
              {roleErr.adminBlocked && pendingTransfers.map((pt) => (
                <Button
                  key={pt.id}
                  type="button"
                  variant="destructive"
                  disabled={!writable || cancellingTransferId === pt.id}
                  data-testid={`sheet-cancel-transfer-${pt.id}`}
                  onClick={() => handleCancelPendingTransfer(pt.id)}
                >
                  {cancellingTransferId === pt.id
                    ? t('blockedBanner.cancelling')
                    : t('blockedBanner.cancelBtn', { code: pt.fromFundCode })}
                </Button>
              ))}
            </div>
          )}

          {roleTarget && <p className="text-sm font-medium text-slate-700">{roleTarget.name}</p>}

          <div className="grid grid-cols-3 gap-2">
            {ROLES.map((r) => (
              <button
                key={r}
                type="button"
                data-testid={`pick-role-${r}`}
                onClick={() => setNextRole(r)}
                className={cn(
                  'min-h-11 rounded-lg border px-2 text-xs font-medium transition-colors sm:text-sm',
                  nextRole === r ? 'border-brand bg-brand-soft text-brand' : 'border-slate-300 bg-white text-slate-700',
                )}
              >
                {tTenant(`roles.${r}`)}
              </button>
            ))}
          </div>

          <div className="flex gap-2 pt-1">
            <Button type="button" variant="outline" size="lg" disabled={rolePending} onClick={() => setRoleTarget(null)} className="flex-1">
              {tSettings('actions.cancel')}
            </Button>
            <Button type="submit" size="lg" disabled={rolePending || !writable} data-testid="role-save-btn" className="flex-1">
              {rolePending ? tSettings('actions.saving') : t('roleSheet.submit')}
            </Button>
          </div>
        </form>
      </BottomSheet>

      {/* Collector Scopes BottomSheet */}
      <BottomSheet
        open={Boolean(scopeTarget)}
        onClose={() => !scopePending && setScopeTarget(null)}
        title={t('scopesSheet.title')}
        closeLabel={tSettings('actions.close')}
      >
        <form onSubmit={handleScopesSubmit} className="flex flex-col gap-4 pb-2">
          {scopeErr && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              {scopeErr}
            </div>
          )}
          <p className="text-xs text-slate-600">{t('scopesSheet.hint')}</p>
          <div className="flex flex-col gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
            {activeHeads.map((h) => (
              <label key={h.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-white">
                <input
                  type="checkbox"
                  data-testid={`scope-head-${h.code}`}
                  checked={scopeHeadIds.includes(h.id)}
                  onChange={() => toggleHeadSelection(scopeHeadIds, setScopeHeadIds, h.id)}
                  className="size-5 rounded border-slate-300 accent-brand"
                />
                <span className="text-sm text-slate-800">{displayName(h, locale)}</span>
              </label>
            ))}
          </div>
          <div className="flex gap-2 pt-1">
            <Button type="button" variant="outline" size="lg" disabled={scopePending} onClick={() => setScopeTarget(null)} className="flex-1">
              {tSettings('actions.cancel')}
            </Button>
            <Button type="submit" size="lg" disabled={scopePending || !writable} data-testid="scopes-save-btn" className="flex-1">
              {scopePending ? tSettings('actions.saving') : t('scopesSheet.submit')}
            </Button>
          </div>
        </form>
      </BottomSheet>

      {/* Reset Password Confirm BottomSheet */}
      <BottomSheet
        open={Boolean(resetTarget)}
        onClose={() => !resetPending && setResetTarget(null)}
        title={t('resetSheet.title')}
        closeLabel={tSettings('actions.close')}
      >
        <div className="flex flex-col gap-4 pb-2">
          {resetErr && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              {resetErr}
            </div>
          )}
          {resetTarget && <p className="font-semibold text-slate-900">{resetTarget.name}</p>}
          <p className="text-sm text-slate-700">{t('resetSheet.warning')}</p>
          <div className="flex gap-2 pt-1">
            <Button type="button" variant="outline" size="lg" disabled={resetPending} onClick={() => setResetTarget(null)} className="flex-1">
              {tSettings('actions.cancel')}
            </Button>
            <Button type="button" variant="destructive" size="lg" disabled={resetPending || !writable} data-testid="reset-pw-confirm-btn" onClick={handleResetConfirm} className="flex-1">
              {resetPending ? tSettings('actions.saving') : t('resetSheet.confirm')}
            </Button>
          </div>
        </div>
      </BottomSheet>

      {/* One-time Temporary Password Display BottomSheet */}
      <BottomSheet
        open={Boolean(tempPwInfo)}
        onClose={() => setTempPwInfo(null)}
        title={t('tempPasswordSheet.title')}
        closeLabel={tSettings('actions.close')}
      >
        {tempPwInfo && (
          <div data-testid="temp-password-sheet" className="flex flex-col gap-4 pb-2">
            {tempPwInfo.loginUrl && (
              <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-brand-soft/60 p-3">
                <BrandMark testId="invite-brand-mark" className="size-10 shrink-0 rounded-xl" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-brand">{t('tempPasswordSheet.appLinkLabel')}</p>
                  <p data-testid="invite-login-url" className="truncate font-mono text-xs text-slate-700">
                    {tempPwInfo.loginUrl}
                  </p>
                </div>
              </div>
            )}
            <p className="text-sm text-slate-700">{t('tempPasswordSheet.desc', { name: tempPwInfo.name })}</p>
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3.5">
              <code data-testid="temp-password-value" className="font-mono text-lg font-bold tracking-wider text-slate-900">
                {tempPwInfo.password}
              </code>
              <Button type="button" variant="outline" onClick={handleCopyTempPw} data-testid="copy-temp-pw-btn">
                {copied ? <Check aria-hidden="true" className="size-4 text-income" /> : <Copy aria-hidden="true" className="size-4" />}
                <span>{copied ? t('tempPasswordSheet.copied') : t('tempPasswordSheet.copy')}</span>
              </Button>
            </div>
            {waOpenedPhone && (
              <p role="status" data-testid="invite-whatsapp-opened" className="rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
                {t('tempPasswordSheet.whatsappOpened', { phone: waOpenedPhone })}
              </p>
            )}
            {tempPwInfo.login && (
              <>
                {tempPwInfo.waHref && (
                  <Button asChild size="lg" className="w-full">
                    <a
                      href={tempPwInfo.waHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="open-whatsapp-invite"
                    >
                      <MessageCircle aria-hidden="true" className="size-4" />
                      <span>{t('tempPasswordSheet.openWhatsapp')}</span>
                    </a>
                  </Button>
                )}
                <Button type="button" variant="secondary" size="lg" data-testid="share-staff-invite"
                  onClick={() => void handleShareInvite()}>
                  <Share2 aria-hidden="true" className="size-4" />
                  {t('tempPasswordSheet.shareInvite')}
                </Button>
                <Button type="button" variant="outline" data-testid="copy-staff-invite"
                  onClick={() => void handleShareInvite(true)}>
                  {t('tempPasswordSheet.copyInvite')}
                </Button>
                {inviteStatus && <p role="status" className="text-sm">{t(`tempPasswordSheet.${inviteStatus}`)}</p>}
              </>
            )}
            <Button type="button" size="lg" data-testid="temp-password-done-btn" onClick={() => setTempPwInfo(null)}>
              {t('tempPasswordSheet.done')}
            </Button>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}

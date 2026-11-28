'use client';

import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  Clock,
  FileText,
  Lock,
  Plus,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { newIdempotencyKey, parseAmountSafe } from '@/components/entry/entry-helpers';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Money } from '@/components/ui/money';
import { EmptyState } from '@/components/ui/states';
import { AttachmentPicker, type UploadedAttachment } from '@/components/upload/attachment-picker';
import { displayName } from '@/lib/display-name';
import { formatTaka } from '@/lib/money';
import { trimText } from '@/lib/text';
import { cn } from '@/lib/utils';
import { LEDGER_ERROR_CODES, type LedgerErrorCode } from '@/server/ledger/error-codes';
import {
  approveTransferAction,
  cancelTransferAction,
  rejectTransferAction,
  requestTransferAction,
} from '@/server/ledger/transfer-actions';
import type {
  TransferFundOptionDto,
  TransferItemDto,
  TransferPaymentMethodOptionDto,
  TransfersPageDataDto,
} from '@/server/ledger/transfers';
import { getAttachmentUrlAction, saveAttachmentAction } from '@/server/uploads/actions';

const KNOWN_LEDGER_ERRORS: ReadonlySet<string> = new Set(LEDGER_ERROR_CODES);

function accountBalanceForPair(
  data: TransfersPageDataDto,
  fundId: string,
  pm: TransferPaymentMethodOptionDto | undefined,
): number {
  if (!pm) return 0;
  if (pm.type === 'cash') {
    return (
      data.accountBalances.find((a) => a.fundId === fundId && a.type === 'asset_cash')?.balance ?? 0
    );
  }
  return (
    data.accountBalances.find((a) => a.fundId === fundId && a.paymentMethodId === pm.id)?.balance ?? 0
  );
}

function statusBadgeStyle(status: TransferItemDto['status']): string {
  switch (status) {
    case 'posted':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800';
    case 'pending_approval':
      return 'border-amber-200 bg-amber-50 text-amber-900';
    case 'rejected':
      return 'border-rose-200 bg-rose-50 text-rose-800';
    case 'cancelled':
      return 'border-slate-200 bg-slate-100 text-slate-700';
  }
}

export function TransfersView({
  slug,
  locale,
  initialData,
}: {
  slug: string;
  locale: 'bn' | 'en';
  initialData: TransfersPageDataDto;
}) {
  const t = useTranslations('transfers');
  const tUi = useTranslations('ui');
  const tShell = useTranslations('shell');
  const tEntry = useTranslations('entry');
  const tLedgerErr = useTranslations('errors.ledger');
  const format = useFormatter();
  const router = useRouter();

  const fromFundSelectId = useId();
  const toFundSelectId = useId();
  const fromPmSelectId = useId();
  const toPmSelectId = useId();
  const amountInputId = useId();
  const dateInputId = useId();
  const reasonInputId = useId();
  const tamleekInputId = useId();
  const attachmentSelectId = useId();
  const approveNoteId = useId();
  const rejectNoteId = useId();
  const cancelNoteId = useId();

  const [data, setData] = useState<TransfersPageDataDto>(initialData);

  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [proofUrl, setProofUrl] = useState<{ transferId: string; url: string } | null>(null);
  const [loadingProofId, setLoadingProofId] = useState<string | null>(null);

  // Create Transfer BottomSheet state
  const activeFunds = data.funds.filter((f) => f.isActive);
  const activePms = data.paymentMethods.filter((pm) => pm.isActive);

  const [createOpen, setCreateOpen] = useState(false);
  const [fromFundId, setFromFundId] = useState('');
  const [toFundId, setToFundId] = useState('');
  const [fromPmId, setFromPmId] = useState('');
  const [toPmId, setToPmId] = useState('');
  const [amountRaw, setAmountRaw] = useState('');
  const [entryDate, setEntryDate] = useState(data.today);
  const [reason, setReason] = useState('');
  const [tamleekNote, setTamleekNote] = useState('');
  const [tamleekAttachmentId, setTamleekAttachmentId] = useState('');
  const [idemKey, setIdemKey] = useState(() => newIdempotencyKey());
  const [createPending, setCreatePending] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);

  // Approve / Reject / Cancel BottomSheets
  const [approveTarget, setApproveTarget] = useState<TransferItemDto | null>(null);
  const [approveNote, setApproveNote] = useState('');
  const [approvePending, setApprovePending] = useState(false);
  const [approveErr, setApproveErr] = useState<string | null>(null);

  const [rejectTarget, setRejectTarget] = useState<TransferItemDto | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [rejectPending, setRejectPending] = useState(false);
  const [rejectErr, setRejectErr] = useState<string | null>(null);

  const [cancelTarget, setCancelTarget] = useState<TransferItemDto | null>(null);
  const [cancelNote, setCancelNote] = useState('');
  const [cancelPending, setCancelPending] = useState(false);
  const [cancelErr, setCancelErr] = useState<string | null>(null);

  const writable = data.writable;
  const canCreate = writable && activeFunds.length >= 2 && activePms.length >= 1;

  const formatErrCode = (code: LedgerErrorCode): string =>
    KNOWN_LEDGER_ERRORS.has(code) ? tLedgerErr(code) : tLedgerErr('SERVER_ERROR');

  const formatDateTime = (iso: string): string =>
    format.dateTime(new Date(iso), {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Dhaka',
    });

  const pendingTransfers = data.transfers.filter((tr) => tr.status === 'pending_approval');
  const historyTransfers = data.transfers.filter((tr) => tr.status !== 'pending_approval');

  const selectedFromFund: TransferFundOptionDto | undefined = activeFunds.find((f) => f.id === fromFundId);
  const selectedFromPm = activePms.find((p) => p.id === fromPmId);
  const availableSourceBalance = selectedFromFund
    ? accountBalanceForPair(data, selectedFromFund.id, selectedFromPm)
    : 0;

  const openCreateSheet = () => {
    const defaultFrom = activeFunds[0]?.id ?? '';
    const defaultTo = activeFunds.find((f) => f.id !== defaultFrom)?.id ?? '';
    const defaultPm = activePms.find((p) => p.type === 'cash')?.id ?? activePms[0]?.id ?? '';
    setFromFundId(defaultFrom);
    setToFundId(defaultTo);
    setFromPmId(defaultPm);
    setToPmId(defaultPm);
    setAmountRaw('');
    setEntryDate(data.today);
    setReason('');
    setTamleekNote('');
    setTamleekAttachmentId('');
    setIdemKey(newIdempotencyKey());
    setCreateErr(null);
    setCreateOpen(true);
  };

  const handleProofUploaded = async (items: UploadedAttachment[]) => {
    const first = items[0];
    if (!first) return;
    setCreateErr(null);
    const res = await saveAttachmentAction(slug, {
      entityType: 'tenant',
      entityId: data.tenantId,
      ...first,
    });
    if (!res.ok) {
      setCreateErr(formatErrCode(res.code));
      return;
    }
    const createdAtt = {
      id: res.data.id,
      r2Key: res.data.r2Key,
      mime: res.data.mime,
      sizeBytes: res.data.sizeBytes,
      createdAt: res.data.createdAt instanceof Date ? res.data.createdAt.toISOString() : String(res.data.createdAt),
    };
    setData((prev) => ({
      ...prev,
      attachments: [createdAtt, ...prev.attachments],
    }));
    setTamleekAttachmentId(res.data.id);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (createPending || !canCreate) return;

    if (!fromFundId || !toFundId || !fromPmId || !toPmId) {
      setCreateErr(t('fieldErrors.required'));
      return;
    }
    if (fromFundId === toFundId) {
      setCreateErr(t('fieldErrors.sameFund'));
      return;
    }

    const parsedAmount = parseAmountSafe(amountRaw);
    if (parsedAmount.error) {
      setCreateErr(tEntry(`amountErrors.${parsedAmount.error}`));
      return;
    }
    if (parsedAmount.poisha === null) {
      setCreateErr(tEntry('amountErrors.required'));
      return;
    }

    const cleanReason = trimText(reason);
    if (cleanReason.length < 5) {
      setCreateErr(t('fieldErrors.reasonTooShort'));
      return;
    }
    if (cleanReason.length > 300) {
      setCreateErr(t('fieldErrors.tooLong'));
      return;
    }

    const isRestricted = selectedFromFund?.isRestricted ?? false;
    const cleanTamleek = trimText(tamleekNote);
    if (isRestricted && cleanTamleek.length < 10) {
      setCreateErr(t('fieldErrors.tamleekTooShort'));
      return;
    }

    if (!isRestricted && entryDate > data.today) {
      setCreateErr(t('fieldErrors.futureDate'));
      return;
    }
    if (!isRestricted && entryDate < data.minDate) {
      setCreateErr(tLedgerErr('BACKDATE_EXCEEDED'));
      return;
    }

    setCreatePending(true);
    setCreateErr(null);

    const res = await requestTransferAction(slug, {
      fromFundId,
      toFundId,
      fromPaymentMethodId: fromPmId,
      toPaymentMethodId: toPmId,
      amount: parsedAmount.poisha,
      entryDate: isRestricted ? data.today : entryDate,
      reason: cleanReason,
      tamleekNote: isRestricted ? cleanTamleek : null,
      tamleekAttachmentId: isRestricted && tamleekAttachmentId ? tamleekAttachmentId : null,
      idempotencyKey: idemKey,
    });

    setCreatePending(false);

    if (!res.ok) {
      if (res.fieldErrors?.toFundId?.includes('sameFund')) {
        setCreateErr(t('fieldErrors.sameFund'));
      } else if (res.fieldErrors?.reason?.includes('reasonTooShort')) {
        setCreateErr(t('fieldErrors.reasonTooShort'));
      } else if (res.fieldErrors?.tamleekNote?.includes('tamleekTooShort')) {
        setCreateErr(t('fieldErrors.tamleekTooShort'));
      } else {
        setCreateErr(formatErrCode(res.code));
      }
      return;
    }

    const tr = res.data.transfer;
    const ff = data.funds.find((f) => f.id === tr.fromFundId);
    const tf = data.funds.find((f) => f.id === tr.toFundId);
    const fpm = data.paymentMethods.find((p) => p.id === fromPmId);
    const tpm = data.paymentMethods.find((p) => p.id === toPmId);
    const createdDto: TransferItemDto = {
      id: tr.id,
      fromFundId: tr.fromFundId,
      fromFundCode: ff?.code ?? '',
      fromFundName: ff?.name ?? '',
      fromFundNameBn: ff?.nameBn ?? null,
      fromFundRestricted: ff?.isRestricted ?? false,
      toFundId: tr.toFundId,
      toFundCode: tf?.code ?? '',
      toFundName: tf?.name ?? '',
      toFundNameBn: tf?.nameBn ?? null,
      fromAccountId: tr.fromAccountId,
      fromAccountLabel: fpm?.label ?? '',
      toAccountId: tr.toAccountId,
      toAccountLabel: tpm?.label ?? '',
      amount: tr.amount,
      reason: tr.reason,
      tamleekNote: tr.tamleekNote,
      tamleekAttachmentId: tr.tamleekAttachmentId,
      approvalMode: tr.approvalMode,
      status: tr.status,
      requestedBy: tr.requestedBy,
      requesterName: '',
      approvedBy: tr.approvedBy,
      approverName: null,
      adminCountAtApproval: tr.adminCountAtApproval,
      decisionNote: tr.decisionNote,
      entryId: tr.entryId,
      createdAt: tr.createdAt instanceof Date ? tr.createdAt.toISOString() : new Date().toISOString(),
      decidedAt: tr.decidedAt instanceof Date ? tr.decidedAt.toISOString() : tr.decidedAt ? String(tr.decidedAt) : null,
    };

    setData((prev) => {
      const exists = prev.transfers.some((x) => x.id === createdDto.id);
      if (exists) return prev;
      const nextFunds =
        res.data.mode === 'direct'
          ? prev.funds.map((f) =>
              f.id === tr.fromFundId
                ? { ...f, totalLiquidBalance: f.totalLiquidBalance - tr.amount }
                : f.id === tr.toFundId
                  ? { ...f, totalLiquidBalance: f.totalLiquidBalance + tr.amount }
                  : f,
            )
          : prev.funds;
      const nextAccounts =
        res.data.mode === 'direct'
          ? prev.accountBalances.map((a) =>
              a.accountId === tr.fromAccountId
                ? { ...a, balance: a.balance - tr.amount }
                : a.accountId === tr.toAccountId
                  ? { ...a, balance: a.balance + tr.amount }
                  : a,
            )
          : prev.accountBalances;
      return {
        ...prev,
        funds: nextFunds,
        accountBalances: nextAccounts,
        transfers: [createdDto, ...prev.transfers],
      };
    });

    setCreateOpen(false);
    setBanner({
      kind: 'success',
      text: res.data.mode === 'direct' ? t('messages.directPosted') : t('messages.requestCreated'),
    });
    router.refresh();
  };

  const handleApproveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (approvePending || !approveTarget) return;

    setApprovePending(true);
    setApproveErr(null);

    const res = await approveTransferAction(slug, {
      transferId: approveTarget.id,
      decisionNote: trimText(approveNote) || null,
    });
    setApprovePending(false);

    if (!res.ok) {
      setApproveErr(formatErrCode(res.code));
      return;
    }

    const updated = res.data.transfer;
    setData((prev) => ({
      ...prev,
      funds: prev.funds.map((f) =>
        f.id === updated.fromFundId
          ? { ...f, totalLiquidBalance: f.totalLiquidBalance - updated.amount }
          : f.id === updated.toFundId
            ? { ...f, totalLiquidBalance: f.totalLiquidBalance + updated.amount }
            : f,
      ),
      accountBalances: prev.accountBalances.map((a) =>
        a.accountId === updated.fromAccountId
          ? { ...a, balance: a.balance - updated.amount }
          : a.accountId === updated.toAccountId
            ? { ...a, balance: a.balance + updated.amount }
            : a,
      ),
      transfers: prev.transfers.map((item) =>
        item.id === updated.id
          ? {
              ...item,
              status: 'posted',
              approvalMode: updated.approvalMode,
              approvedBy: updated.approvedBy,
              adminCountAtApproval: updated.adminCountAtApproval,
              decisionNote: updated.decisionNote,
              entryId: updated.entryId,
              decidedAt:
                updated.decidedAt instanceof Date
                  ? updated.decidedAt.toISOString()
                  : new Date().toISOString(),
            }
          : item,
      ),
    }));

    setApproveTarget(null);
    setApproveNote('');
    setBanner({ kind: 'success', text: t('messages.approved') });
    router.refresh();
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (rejectPending || !rejectTarget) return;

    const clean = trimText(rejectNote);
    if (clean.length < 5) {
      setRejectErr(t('fieldErrors.decisionNoteTooShort'));
      return;
    }

    setRejectPending(true);
    setRejectErr(null);

    const res = await rejectTransferAction(slug, {
      transferId: rejectTarget.id,
      decisionNote: clean,
    });
    setRejectPending(false);

    if (!res.ok) {
      if (res.fieldErrors?.decisionNote?.includes('decisionNoteTooShort')) {
        setRejectErr(t('fieldErrors.decisionNoteTooShort'));
      } else {
        setRejectErr(formatErrCode(res.code));
      }
      return;
    }

    setData((prev) => ({
      ...prev,
      transfers: prev.transfers.map((item) =>
        item.id === rejectTarget.id
          ? {
              ...item,
              status: 'rejected',
              approvedBy: prev.currentUserId,
              decisionNote: res.data.decisionNote,
              decidedAt: new Date().toISOString(),
            }
          : item,
      ),
    }));

    setRejectTarget(null);
    setRejectNote('');
    setBanner({ kind: 'success', text: t('messages.rejected') });
    router.refresh();
  };

  const handleCancelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cancelPending || !cancelTarget) return;

    setCancelPending(true);
    setCancelErr(null);

    const clean = trimText(cancelNote) || null;
    const res = await cancelTransferAction(slug, {
      transferId: cancelTarget.id,
      note: clean,
    });
    setCancelPending(false);

    if (!res.ok) {
      setCancelErr(formatErrCode(res.code));
      return;
    }

    setData((prev) => ({
      ...prev,
      transfers: prev.transfers.map((item) =>
        item.id === cancelTarget.id
          ? {
              ...item,
              status: 'cancelled',
              decisionNote: clean,
              decidedAt: new Date().toISOString(),
            }
          : item,
      ),
    }));

    setCancelTarget(null);
    setCancelNote('');
    setBanner({ kind: 'success', text: t('messages.cancelled') });
    router.refresh();
  };

  const handleViewProof = async (transferId: string, attachmentId: string) => {
    if (loadingProofId) return;
    setLoadingProofId(transferId);
    setBanner(null);
    try {
      const res = await getAttachmentUrlAction(slug, { attachmentId });
      if (res.ok) {
        setProofUrl({ transferId, url: res.data.url });
      } else {
        setBanner({ kind: 'error', text: formatErrCode(res.code) });
      }
    } finally {
      setLoadingProofId(null);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {!writable && (
        <p
          data-testid="transfers-readonly"
          className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          {t('readOnlyNotice')}
        </p>
      )}

      {banner && (
        <div
          role={banner.kind === 'error' ? 'alert' : 'status'}
          data-testid="transfers-banner"
          className={cn(
            'flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm font-medium',
            banner.kind === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900',
          )}
        >
          {banner.kind === 'success' ? (
            <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-income" />
          ) : (
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-expense" />
          )}
          <span className="min-w-0 flex-1">{banner.text}</span>
        </div>
      )}

      {/* Top action bar + fund liquid balances summary */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-700">{t('fundBalancesTitle')}</h2>
          <Button
            type="button"
            size="lg"
            data-testid="new-transfer-btn"
            disabled={!canCreate}
            onClick={openCreateSheet}
            className="w-full sm:w-auto"
          >
            <Plus aria-hidden="true" className="size-4" />
            <span>{t('newTransfer')}</span>
          </Button>
        </div>

        {activeFunds.length < 2 || activePms.length < 1 ? (
          <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
            {t('needTwoFunds')}
          </p>
        ) : (
          <div
            data-testid="transfers-fund-balances"
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
          >
            {activeFunds.map((fund) => (
              <div
                key={fund.id}
                data-testid={`fund-balance-${fund.code}`}
                className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-semibold text-slate-900">
                      {displayName(fund, locale)}
                    </span>
                    {fund.isRestricted && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                        <Lock aria-hidden="true" className="size-3" />
                        {tUi('restricted')}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500">{fund.code}</p>
                </div>
                <Money value={fund.totalLiquidBalance} locale={locale} kind="neutral" />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Pending approvals section */}
      {pendingTransfers.length > 0 && (
        <section data-testid="pending-transfers-section" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
              <Clock aria-hidden="true" className="size-4 text-amber-600" />
              <span>{t('pendingTitle', { count: pendingTransfers.length })}</span>
            </h2>
            <p className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-950">
              {data.activeAdminCount >= 2
                ? t('shariahAdminNotice.makerChecker', { admins: data.activeAdminCount })
                : t('shariahAdminNotice.soloAdmin')}
            </p>
          </div>

          <ul className="flex flex-col gap-3">
            {pendingTransfers.map((tr) => {
              const fromName = displayName(
                { name: tr.fromFundName, nameBn: tr.fromFundNameBn },
                locale,
              );
              const toName = displayName(
                { name: tr.toFundName, nameBn: tr.toFundNameBn },
                locale,
              );
              const isMakerCheckerSelf =
                tr.fromFundRestricted &&
                data.activeAdminCount >= 2 &&
                tr.requestedBy === data.currentUserId;

              return (
                <li
                  key={tr.id}
                  data-testid={`pending-transfer-${tr.id}`}
                  className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-white p-4 shadow-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-slate-900">
                        <span>{fromName}</span>
                        {tr.fromFundRestricted && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                            <Lock aria-hidden="true" className="size-3" />
                            {tUi('restricted')}
                          </span>
                        )}
                        <ArrowRight aria-hidden="true" className="size-4 text-slate-400" />
                        <span>{toName}</span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-600">
                        {tr.fromAccountLabel} → {tr.toAccountLabel}
                      </p>
                    </div>
                    <Money
                      value={tr.amount}
                      locale={locale}
                      kind="transfer"
                      kindLabel={tUi('moneyKind.transfer')}
                      className="text-base"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5 text-sm text-slate-700">
                    <p className="break-words">
                      <span className="font-medium text-slate-900">{t('card.reason')}: </span>
                      {tr.reason}
                    </p>
                    {tr.tamleekNote && (
                      <p className="rounded-lg border border-amber-100 bg-amber-50/50 px-3 py-2 text-xs text-slate-800 break-words">
                        <span className="font-semibold text-amber-950">{t('card.tamleek')}: </span>
                        {tr.tamleekNote}
                      </p>
                    )}
                    {tr.tamleekAttachmentId && (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="default"
                          data-testid={`view-proof-${tr.id}`}
                          disabled={loadingProofId === tr.id}
                          onClick={() => handleViewProof(tr.id, tr.tamleekAttachmentId!)}
                        >
                          <FileText aria-hidden="true" className="size-4" />
                          <span>{t('card.viewProof')}</span>
                        </Button>
                        {proofUrl?.transferId === tr.id && (
                          <a
                            href={proofUrl.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-11 items-center text-xs font-medium text-brand underline underline-offset-4"
                          >
                            {t('card.proof')}
                          </a>
                        )}
                      </div>
                    )}
                  </div>

                  <p className="text-xs text-slate-500">
                    {t('card.requestedBy', { name: tr.requesterName || t('card.from') })} ·{' '}
                    {formatDateTime(tr.createdAt)}
                  </p>

                  {isMakerCheckerSelf && (
                    <p
                      data-testid={`maker-checker-notice-${tr.id}`}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700"
                    >
                      {t('card.makerCheckerWaiting')}
                    </p>
                  )}

                  <div className="flex flex-wrap gap-2 pt-1">
                    {!isMakerCheckerSelf && (
                      <Button
                        type="button"
                        size="default"
                        data-testid={`approve-transfer-${tr.id}`}
                        disabled={!writable}
                        onClick={() => {
                          setApproveTarget(tr);
                          setApproveNote('');
                          setApproveErr(null);
                        }}
                      >
                        <CheckCircle2 aria-hidden="true" className="size-4" />
                        <span>{t('actions.approve')}</span>
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="default"
                      data-testid={`reject-transfer-${tr.id}`}
                      disabled={!writable}
                      onClick={() => {
                        setRejectTarget(tr);
                        setRejectNote('');
                        setRejectErr(null);
                      }}
                    >
                      <XCircle aria-hidden="true" className="size-4 text-expense" />
                      <span>{t('actions.reject')}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="default"
                      data-testid={`cancel-transfer-${tr.id}`}
                      disabled={!writable}
                      onClick={() => {
                        setCancelTarget(tr);
                        setCancelNote('');
                        setCancelErr(null);
                      }}
                    >
                      <span>{t('actions.cancel')}</span>
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* History / Empty state */}
      {data.transfers.length === 0 ? (
        <EmptyState
          title={t('emptyTitle')}
          description={t('emptyDesc')}
          icon={<ArrowLeftRight aria-hidden="true" className="size-6" />}
        />
      ) : (
        <section data-testid="transfer-history-section" className="flex flex-col gap-3">
          <h2 className="text-base font-semibold text-slate-900">{t('historyTitle')}</h2>
          {historyTransfers.length === 0 ? (
            <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
              {t('emptyHistory')}
            </p>
          ) : (
            <ul className="flex flex-col gap-3">
              {historyTransfers.map((tr) => {
                const fromName = displayName(
                  { name: tr.fromFundName, nameBn: tr.fromFundNameBn },
                  locale,
                );
                const toName = displayName(
                  { name: tr.toFundName, nameBn: tr.toFundNameBn },
                  locale,
                );
                return (
                  <li
                    key={tr.id}
                    data-testid={`transfer-card-${tr.id}`}
                    className="flex flex-col gap-2.5 rounded-2xl border border-slate-200 bg-white p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-slate-900">
                          <span>{fromName}</span>
                          {tr.fromFundRestricted && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                              <Lock aria-hidden="true" className="size-3" />
                              {tUi('restricted')}
                            </span>
                          )}
                          <ArrowRight aria-hidden="true" className="size-4 text-slate-400" />
                          <span>{toName}</span>
                        </div>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {tr.fromAccountLabel} → {tr.toAccountLabel}
                        </p>
                      </div>
                      <Money
                        value={tr.amount}
                        locale={locale}
                        kind="transfer"
                        kindLabel={tUi('moneyKind.transfer')}
                        className="text-base"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        data-testid={`transfer-status-${tr.id}`}
                        className={cn(
                          'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium',
                          statusBadgeStyle(tr.status),
                        )}
                      >
                        {t(`status.${tr.status}`)}
                      </span>
                      {tr.approvalMode && (
                        <span
                          data-testid={`transfer-mode-${tr.id}`}
                          className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700"
                        >
                          {t(`mode.${tr.approvalMode}`)}
                        </span>
                      )}
                      {tr.adminCountAtApproval !== null && tr.status === 'posted' && (
                        <span className="text-xs text-slate-500">
                          {t('card.adminSnapshot', { count: tr.adminCountAtApproval })}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-col gap-1 text-sm text-slate-700">
                      <p className="break-words">
                        <span className="font-medium text-slate-900">{t('card.reason')}: </span>
                        {tr.reason}
                      </p>
                      {tr.tamleekNote && (
                        <p className="text-xs text-slate-700 break-words">
                          <span className="font-semibold text-slate-900">{t('card.tamleek')}: </span>
                          {tr.tamleekNote}
                        </p>
                      )}
                      {tr.decisionNote && (
                        <p className="text-xs text-slate-600 break-words">
                          <span className="font-medium text-slate-800">{t('card.decisionNote')}: </span>
                          {tr.decisionNote}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                      {tr.requesterName && <span>{t('card.requestedBy', { name: tr.requesterName })}</span>}
                      {tr.approverName && tr.status === 'posted' && (
                        <span>{t('card.approvedBy', { name: tr.approverName })}</span>
                      )}
                      {tr.approverName && tr.status === 'rejected' && (
                        <span>{t('card.rejectedBy', { name: tr.approverName })}</span>
                      )}
                      <span>{formatDateTime(tr.decidedAt ?? tr.createdAt)}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* Create Transfer BottomSheet */}
      <BottomSheet
        open={createOpen}
        onClose={() => !createPending && setCreateOpen(false)}
        title={t('form.title')}
        closeLabel={tShell('close')}
      >
        <form onSubmit={handleCreateSubmit} className="flex flex-col gap-4 pb-2">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={fromFundSelectId} className="text-sm font-medium text-slate-800">
                {t('form.fromFund')}
              </label>
              <select
                id={fromFundSelectId}
                data-testid="transfer-from-fund"
                value={fromFundId}
                onChange={(e) => {
                  const nextFrom = e.target.value;
                  setFromFundId(nextFrom);
                  if (nextFrom === toFundId) {
                    const alt = activeFunds.find((f) => f.id !== nextFrom);
                    if (alt) setToFundId(alt.id);
                  }
                }}
                className="h-12 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-900"
              >
                {activeFunds.map((f) => (
                  <option key={f.id} value={f.id}>
                    {displayName(f, locale)}
                    {f.isRestricted ? ` (${tUi('restricted')})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={toFundSelectId} className="text-sm font-medium text-slate-800">
                {t('form.toFund')}
              </label>
              <select
                id={toFundSelectId}
                data-testid="transfer-to-fund"
                value={toFundId}
                onChange={(e) => setToFundId(e.target.value)}
                className="h-12 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-900"
              >
                {activeFunds.map((f) => (
                  <option key={f.id} value={f.id}>
                    {displayName(f, locale)}
                    {f.isRestricted ? ` (${tUi('restricted')})` : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={fromPmSelectId} className="text-sm font-medium text-slate-800">
                {t('form.fromPm')}
              </label>
              <select
                id={fromPmSelectId}
                data-testid="transfer-from-pm"
                value={fromPmId}
                onChange={(e) => setFromPmId(e.target.value)}
                className="h-12 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-900"
              >
                {activePms.map((pm) => (
                  <option key={pm.id} value={pm.id}>
                    {pm.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-slate-600" data-testid="transfer-source-balance">
                {t('form.availableBalance', { balance: formatTaka(availableSourceBalance, locale) })}
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={toPmSelectId} className="text-sm font-medium text-slate-800">
                {t('form.toPm')}
              </label>
              <select
                id={toPmSelectId}
                data-testid="transfer-to-pm"
                value={toPmId}
                onChange={(e) => setToPmId(e.target.value)}
                className="h-12 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-900"
              >
                {activePms.map((pm) => (
                  <option key={pm.id} value={pm.id}>
                    {pm.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={amountInputId} className="text-sm font-medium text-slate-800">
                {t('form.amount')}
              </label>
              <Input
                id={amountInputId}
                data-testid="transfer-amount"
                inputMode="decimal"
                value={amountRaw}
                onChange={(e) => setAmountRaw(e.target.value)}
                placeholder={t('form.amountPlaceholder')}
              />
            </div>

            {!selectedFromFund?.isRestricted ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={dateInputId} className="text-sm font-medium text-slate-800">
                  {t('form.entryDate')}
                </label>
                <Input
                  id={dateInputId}
                  data-testid="transfer-date"
                  type="date"
                  min={data.minDate}
                  max={data.today}
                  value={entryDate}
                  onChange={(e) => setEntryDate(e.target.value)}
                />
              </div>
            ) : (
              <div className="flex items-end">
                <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
                  {t('form.restrictedDateHint')}
                </p>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={reasonInputId} className="text-sm font-medium text-slate-800">
              {t('form.reason')}
            </label>
            <textarea
              id={reasonInputId}
              data-testid="transfer-reason"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('form.reasonPlaceholder')}
              className="min-h-20 w-full rounded-lg border border-slate-300 bg-white p-3 text-base text-slate-900 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-900"
            />
          </div>

          {selectedFromFund?.isRestricted && (
            <div className="flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50/70 p-3.5">
              <div data-testid="tamleek-shariah-warning" className="flex items-start gap-2.5">
                <ShieldAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-amber-700" />
                <div className="flex flex-col gap-0.5 text-xs text-amber-950">
                  <p className="font-semibold">{t('form.shariahWarningTitle')}</p>
                  <p>{t('form.shariahWarningBody')}</p>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={tamleekInputId} className="text-sm font-medium text-slate-900">
                  {t('form.tamleekNote')}
                </label>
                <textarea
                  id={tamleekInputId}
                  data-testid="transfer-tamleek-note"
                  rows={3}
                  value={tamleekNote}
                  onChange={(e) => setTamleekNote(e.target.value)}
                  placeholder={t('form.tamleekPlaceholder')}
                  className="min-h-24 w-full rounded-lg border border-amber-300 bg-white p-3 text-base text-slate-900 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-900"
                />
              </div>

              <div className="flex flex-col gap-2">
                <label htmlFor={attachmentSelectId} className="text-sm font-medium text-slate-900">
                  {t('form.tamleekAttachment')}
                </label>
                <select
                  id={attachmentSelectId}
                  data-testid="transfer-tamleek-attachment-select"
                  value={tamleekAttachmentId}
                  onChange={(e) => setTamleekAttachmentId(e.target.value)}
                  className="h-12 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-900"
                >
                  <option value="">{t('form.noAttachment')}</option>
                  {data.attachments.map((att) => (
                    <option key={att.id} value={att.id}>
                      {t('form.attachmentOption', {
                        mime: att.mime,
                        kb: Math.ceil(att.sizeBytes / 1024),
                        ref: att.id.slice(-6),
                        time: formatDateTime(att.createdAt),
                      })}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-slate-600">{t('form.uploadProofHint')}</p>
                <AttachmentPicker
                  slug={slug}
                  disabled={!writable || createPending}
                  maxFiles={1}
                  onUploaded={handleProofUploaded}
                />
              </div>
            </div>
          )}

          {createErr && (
            <p
              role="alert"
              data-testid="transfer-form-error"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
            >
              {createErr}
            </p>
          )}

          <Button
            type="submit"
            size="lg"
            data-testid="transfer-submit-btn"
            disabled={createPending || !canCreate}
            className="w-full"
          >
            {createPending
              ? t('form.submitting')
              : selectedFromFund?.isRestricted
                ? t('form.submitRequest')
                : t('form.submitDirect')}
          </Button>
        </form>
      </BottomSheet>

      {/* Approve Transfer BottomSheet */}
      <BottomSheet
        open={approveTarget !== null}
        onClose={() => !approvePending && setApproveTarget(null)}
        title={t('approveSheet.title')}
        description={
          approveTarget
            ? t('approveSheet.desc', {
                amount: formatTaka(approveTarget.amount, locale),
                from: displayName(
                  { name: approveTarget.fromFundName, nameBn: approveTarget.fromFundNameBn },
                  locale,
                ),
                to: displayName(
                  { name: approveTarget.toFundName, nameBn: approveTarget.toFundNameBn },
                  locale,
                ),
              })
            : undefined
        }
        closeLabel={tShell('close')}
      >
        <form onSubmit={handleApproveSubmit} className="flex flex-col gap-4 pb-2">
          {approveTarget?.fromFundRestricted && data.activeAdminCount === 1 && (
            <p
              data-testid="solo-admin-confirm-notice"
              className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950"
            >
              {t('approveSheet.soloConfirm')}
            </p>
          )}

          <div className="flex flex-col gap-1.5">
            <label htmlFor={approveNoteId} className="text-sm font-medium text-slate-800">
              {t('approveSheet.noteLabel')}
            </label>
            <Input
              id={approveNoteId}
              data-testid="approve-note-input"
              value={approveNote}
              onChange={(e) => setApproveNote(e.target.value)}
              placeholder={t('approveSheet.notePlaceholder')}
            />
          </div>

          {approveErr && (
            <p
              role="alert"
              data-testid="approve-form-error"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
            >
              {approveErr}
            </p>
          )}

          <Button
            type="submit"
            size="lg"
            data-testid="approve-confirm-btn"
            disabled={approvePending}
            className="w-full"
          >
            {approvePending ? t('approveSheet.pending') : t('approveSheet.confirm')}
          </Button>
        </form>
      </BottomSheet>

      {/* Reject Transfer BottomSheet */}
      <BottomSheet
        open={rejectTarget !== null}
        onClose={() => !rejectPending && setRejectTarget(null)}
        title={t('rejectSheet.title')}
        description={
          rejectTarget
            ? t('rejectSheet.desc', {
                amount: formatTaka(rejectTarget.amount, locale),
                from: displayName(
                  { name: rejectTarget.fromFundName, nameBn: rejectTarget.fromFundNameBn },
                  locale,
                ),
                to: displayName(
                  { name: rejectTarget.toFundName, nameBn: rejectTarget.toFundNameBn },
                  locale,
                ),
              })
            : undefined
        }
        closeLabel={tShell('close')}
      >
        <form onSubmit={handleRejectSubmit} className="flex flex-col gap-4 pb-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={rejectNoteId} className="text-sm font-medium text-slate-800">
              {t('rejectSheet.noteLabel')}
            </label>
            <textarea
              id={rejectNoteId}
              data-testid="reject-note-input"
              rows={2}
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder={t('rejectSheet.notePlaceholder')}
              className="min-h-20 w-full rounded-lg border border-slate-300 bg-white p-3 text-base text-slate-900 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-900"
            />
          </div>

          {rejectErr && (
            <p
              role="alert"
              data-testid="reject-form-error"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
            >
              {rejectErr}
            </p>
          )}

          <Button
            type="submit"
            variant="destructive"
            size="lg"
            data-testid="reject-confirm-btn"
            disabled={rejectPending}
            className="w-full"
          >
            {rejectPending ? t('rejectSheet.pending') : t('rejectSheet.confirm')}
          </Button>
        </form>
      </BottomSheet>

      {/* Cancel Transfer BottomSheet */}
      <BottomSheet
        open={cancelTarget !== null}
        onClose={() => !cancelPending && setCancelTarget(null)}
        title={t('cancelSheet.title')}
        description={
          cancelTarget
            ? t('cancelSheet.desc', {
                amount: formatTaka(cancelTarget.amount, locale),
                from: displayName(
                  { name: cancelTarget.fromFundName, nameBn: cancelTarget.fromFundNameBn },
                  locale,
                ),
                to: displayName(
                  { name: cancelTarget.toFundName, nameBn: cancelTarget.toFundNameBn },
                  locale,
                ),
              })
            : undefined
        }
        closeLabel={tShell('close')}
      >
        <form onSubmit={handleCancelSubmit} className="flex flex-col gap-4 pb-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={cancelNoteId} className="text-sm font-medium text-slate-800">
              {t('cancelSheet.noteLabel')}
            </label>
            <Input
              id={cancelNoteId}
              data-testid="cancel-note-input"
              value={cancelNote}
              onChange={(e) => setCancelNote(e.target.value)}
              placeholder={t('cancelSheet.notePlaceholder')}
            />
          </div>

          {cancelErr && (
            <p
              role="alert"
              data-testid="cancel-form-error"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
            >
              {cancelErr}
            </p>
          )}

          <Button
            type="submit"
            variant="outline"
            size="lg"
            data-testid="cancel-confirm-btn"
            disabled={cancelPending}
            className="w-full"
          >
            {cancelPending ? t('cancelSheet.pending') : t('cancelSheet.confirm')}
          </Button>
        </form>
      </BottomSheet>
    </div>
  );
}

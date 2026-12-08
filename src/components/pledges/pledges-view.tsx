'use client';

import {
  AlertTriangle,
  CalendarCheck,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Coins,
  Minus,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  ReceiptText,
  RotateCcw,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';
import { BottomSheet } from '@/components/layout/bottom-sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Money } from '@/components/ui/money';
import { SearchablePicker } from '@/components/ui/searchable-picker';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { AttachmentPicker, type UploadedAttachment } from '@/components/upload/attachment-picker';
import { Link, useRouter } from '@/i18n/navigation';
import { displayName } from '@/lib/display-name';
import { formatTaka, MoneyError, toPoisha } from '@/lib/money';
import { checkReceiptBookPage, localizeDigits } from '@/lib/receipt-book-page';
import { trimText } from '@/lib/text';
import { ulid } from '@/lib/ulid';
import { cn } from '@/lib/utils';
import { reverseEntryAction } from '@/server/ledger/actions';
import type {
  MatrixCellStatus,
  PledgeCardDto,
  PledgeFrequency,
  PledgePaymentHistoryDto,
  PledgesPageDataDto,
  PledgeStatus,
} from '@/server/ledger/pledge';
import {
  cancelPledgeAction,
  createPledgeAction,
  pausePledgeAction,
  recordPledgePaymentAction,
  resumePledgeAction,
  updatePledgeAmountAction,
} from '@/server/ledger/pledge-actions';

type StatusFilter = 'all' | 'active' | 'paused' | 'cancelled';

interface PaymentResultBanner {
  replay: boolean;
  amount: number;
  allocatedAmount: number;
  extraDonationAmount: number;
  receiptId: string | null;
  receiptNo: string | null;
}

function parsePositiveAmount(raw: string): number | null {
  try {
    const p = toPoisha(raw);
    return p > 0 ? p : null;
  } catch (err) {
    if (err instanceof MoneyError) return null;
    return null;
  }
}

function isPeriodFormatValid(val: string, frequency: PledgeFrequency): boolean {
  const s = trimText(val);
  if (frequency === 'monthly') {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(s);
    if (!m) return false;
    const y = Number(m[1]);
    return y >= 2000 && y <= 2100;
  }
  const m = /^(\d{4})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  return y >= 2000 && y <= 2100;
}

function cellClasses(status: MatrixCellStatus): string {
  switch (status) {
    case 'paid':
      return 'border-emerald-300 bg-emerald-50 text-emerald-900';
    case 'partial':
      return 'border-amber-300 bg-amber-50 text-amber-950';
    case 'unpaid':
      return 'border-rose-300 bg-rose-50 text-rose-900';
    case 'waived':
    case 'not_yet':
      return 'border-slate-200 bg-slate-50 text-slate-500';
  }
}

function CellIcon({ status }: { status: MatrixCellStatus }) {
  switch (status) {
    case 'paid':
      return (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 font-bold">
          <Check className="size-3.5" />
          <span>✓</span>
        </span>
      );
    case 'partial':
      return (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 font-bold">
          <CircleDot className="size-3.5" />
          <span>◐</span>
        </span>
      );
    case 'unpaid':
      return (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 font-bold">
          <X className="size-3.5" />
          <span>✗</span>
        </span>
      );
    case 'waived':
    case 'not_yet':
      return (
        <span aria-hidden="true" className="inline-flex items-center gap-0.5 font-semibold">
          <Minus className="size-3.5" />
          <span>—</span>
        </span>
      );
  }
}

function pledgeStatusBadgeClass(status: PledgeStatus): string {
  switch (status) {
    case 'active':
      return 'border-emerald-300 bg-emerald-50 text-emerald-900';
    case 'paused':
      return 'border-amber-300 bg-amber-50 text-amber-950';
    case 'cancelled':
      return 'border-slate-300 bg-slate-100 text-slate-700';
    case 'completed':
      return 'border-brand/30 bg-brand-soft text-brand';
  }
}

const selectClass =
  'h-12 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-50';

export function PledgesView({
  slug,
  locale,
  writable,
  data,
}: {
  slug: string;
  locale: 'bn' | 'en';
  writable: boolean;
  data: PledgesPageDataDto;
}) {
  const t = useTranslations('pledges');
  const tErr = useTranslations('errors.ledger');
  const tShell = useTranslations('shell');
  const tUi = useTranslations('ui');
  const router = useRouter();

  const searchId = useId();
  const fundFieldId = useId();
  const headFieldId = useId();
  const subtypeFieldId = useId();
  const amountFieldId = useId();
  const startFieldId = useId();
  const endFieldId = useId();
  const notesFieldId = useId();
  const payAmountId = useId();
  const payMethodId = useId();
  const payDateId = useId();
  const payMemoId = useId();
  const updateAmountId = useId();
  const reverseReasonId = useId();

  const numFmt = useMemo(() => new Intl.NumberFormat(locale === 'en' ? 'en-IN' : 'bn-BD'), [locale]);
  const formatNum = (n: number) => (locale === 'en' ? String(n) : numFmt.format(n));

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [paymentResult, setPaymentResult] = useState<PaymentResultBanner | null>(null);

  // Create Pledge BottomSheet state
  const [createOpen, setCreateOpen] = useState(false);
  const [cDonorId, setCDonorId] = useState(() => data.donors[0]?.id ?? '');
  const [cFundId, setCFundId] = useState(() => data.funds[0]?.id ?? '');
  const [cHeadId, setCHeadId] = useState('');
  const [cSubtypeId, setCSubtypeId] = useState('');
  const [cFreq, setCFreq] = useState<PledgeFrequency>('monthly');
  const [cAmount, setCAmount] = useState('');
  const [cStartPeriod, setCStartPeriod] = useState(data.currentPeriodMonthly);
  const [cEndPeriod, setCEndPeriod] = useState('');
  const [cNotes, setCNotes] = useState('');
  const [cPending, setCPending] = useState(false);
  const [cErr, setCErr] = useState<string | null>(null);
  const [cFieldErrs, setCFieldErrs] = useState<Record<string, string[]> | undefined>();

  // Record Payment BottomSheet state
  const [payTarget, setPayTarget] = useState<PledgeCardDto | null>(null);
  const [payMode, setPayMode] = useState<'fifo' | 'pick'>('fifo');
  const [pickedPeriodIds, setPickedPeriodIds] = useState<string[]>([]);
  const [payAmount, setPayAmount] = useState('');
  const [payPmId, setPayPmId] = useState(() => data.paymentMethods[0]?.id ?? '');
  const [payDate, setPayDate] = useState(data.today);
  const [payMemo, setPayMemo] = useState('');
  const [paySlipNumber, setPaySlipNumber] = useState('');
  const [extraUsedPages, setExtraUsedPages] = useState<number[]>([]);
  const [payAttachment, setPayAttachment] = useState<UploadedAttachment[]>([]);
  const [payUploading, setPayUploading] = useState(false);
  const [payIdemKey, setPayIdemKey] = useState('');
  const [payPending, setPayPending] = useState(false);
  const [payErr, setPayErr] = useState<string | null>(null);
  const [payFieldErrs, setPayFieldErrs] = useState<Record<string, string[]> | undefined>();

  // Update Amount BottomSheet state
  const [amountTarget, setAmountTarget] = useState<PledgeCardDto | null>(null);
  const [newAmountStr, setNewAmountStr] = useState('');
  const [amountPending, setAmountPending] = useState(false);
  const [amountErr, setAmountErr] = useState<string | null>(null);

  // Pause / Resume / Cancel BottomSheet state
  const [statusAction, setStatusAction] = useState<{
    pledge: PledgeCardDto;
    kind: 'pause' | 'resume' | 'cancel';
  } | null>(null);
  const [statusPending, setStatusPending] = useState(false);
  const [statusErr, setStatusErr] = useState<string | null>(null);

  // Reverse Payment BottomSheet state
  const [reverseTarget, setReverseTarget] = useState<PledgePaymentHistoryDto | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseIdemKey, setReverseIdemKey] = useState('');
  const [reversePending, setReversePending] = useState(false);
  const [reverseErr, setReverseErr] = useState<string | null>(null);

  const headsForFund = useMemo(() => {
    return data.heads.filter((h) => h.scope === 'global' || h.allowedFundIds.includes(cFundId));
  }, [data.heads, cFundId]);

  const effectiveHeadId = useMemo(() => {
    if (headsForFund.some((h) => h.id === cHeadId)) return cHeadId;
    return headsForFund[0]?.id ?? '';
  }, [headsForFund, cHeadId]);

  const subtypesForHead = useMemo(() => {
    return data.subtypes.filter((s) => s.headId === effectiveHeadId);
  }, [data.subtypes, effectiveHeadId]);

  const effectiveSubtypeId = useMemo(() => {
    return subtypesForHead.some((s) => s.id === cSubtypeId) ? cSubtypeId : '';
  }, [subtypesForHead, cSubtypeId]);

  const monthByPeriod = useMemo(
    () => new Map(data.monthLabels.map((m) => [m.period, m])),
    [data.monthLabels],
  );

  const visiblePledges = useMemo(() => {
    const q = trimText(query).toLowerCase();
    return data.pledges.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (overdueOnly && p.arrearsCount === 0) return false;
      if (!q) return true;
      return (
        p.donorName.toLowerCase().includes(q) ||
        (p.donorNameBn?.toLowerCase().includes(q) ?? false) ||
        p.donorCode.toLowerCase().includes(q)
      );
    });
  }, [data.pledges, statusFilter, overdueOnly, query]);

  const activeCount = useMemo(() => data.pledges.filter((p) => p.status === 'active').length, [data.pledges]);
  const hasActiveBooks = Object.keys(data.receiptBookPages.ranges).length > 0;
  const paySlipCheck = useMemo(
    () => checkReceiptBookPage(paySlipNumber, data.receiptBookPages, extraUsedPages),
    [paySlipNumber, data.receiptBookPages, extraUsedPages],
  );
  const paySlipInvalid =
    paySlipCheck.status === 'invalid_format' ||
    paySlipCheck.status === 'out_of_range' ||
    paySlipCheck.status === 'already_used' ||
    paySlipCheck.status === 'no_books';
  const paySlipErrorText =
    paySlipCheck.status === 'invalid_format'
      ? t('paymentSheet.slipPageInvalid')
      : paySlipCheck.status === 'out_of_range'
        ? t('paymentSheet.slipPageOutOfRange')
        : paySlipCheck.status === 'already_used'
          ? t('paymentSheet.slipPageAlreadyUsed')
          : paySlipCheck.status === 'no_books'
            ? t('paymentSheet.slipNoActiveBook')
            : null;
  const totalArrearsPeriods = useMemo(
    () => data.pledges.reduce((sum, p) => sum + p.arrearsCount, 0),
    [data.pledges],
  );

  const switchYear = (delta: number) => {
    const nextYear = Math.min(2100, Math.max(2000, data.year + delta));
    router.push(`/t/${slug}/pledges?year=${nextYear}`);
  };

  const openCreateSheet = () => {
    const defaultFundId = data.funds[0]?.id ?? '';
    const validHeads = data.heads.filter((h) => h.scope === 'global' || h.allowedFundIds.includes(defaultFundId));
    setCDonorId(data.donors[0]?.id ?? '');
    setCFundId(defaultFundId);
    setCHeadId(validHeads[0]?.id ?? '');
    setCSubtypeId('');
    setCFreq('monthly');
    setCAmount('');
    setCStartPeriod(data.currentPeriodMonthly);
    setCEndPeriod('');
    setCNotes('');
    setCErr(null);
    setCFieldErrs(undefined);
    setCreateOpen(true);
  };

  const handleFrequencyChange = (nextFreq: PledgeFrequency) => {
    setCFreq(nextFreq);
    setCStartPeriod(nextFreq === 'monthly' ? data.currentPeriodMonthly : data.currentPeriodYearly);
    setCEndPeriod('');
    setCFieldErrs(undefined);
    setCErr(null);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cPending) return;

    const errs: Record<string, string[]> = {};
    if (!cDonorId) errs.donorId = ['required'];
    if (!cFundId) errs.fundId = ['required'];
    if (!effectiveHeadId) errs.headId = ['required'];
    const amountPoisha = parsePositiveAmount(cAmount);
    if (!amountPoisha) errs.amount = ['invalidAmount'];
    if (!isPeriodFormatValid(cStartPeriod, cFreq)) errs.startPeriod = ['invalidPeriod'];
    const cleanEnd = trimText(cEndPeriod);
    if (cleanEnd) {
      if (!isPeriodFormatValid(cleanEnd, cFreq)) {
        errs.endPeriod = ['invalidPeriod'];
      } else if (isPeriodFormatValid(cStartPeriod, cFreq) && cleanEnd < trimText(cStartPeriod)) {
        errs.endPeriod = ['endBeforeStart'];
      }
    }

    if (Object.keys(errs).length > 0) {
      setCFieldErrs(errs);
      setCErr(tErr('INVALID_INPUT'));
      return;
    }

    setCPending(true);
    setCErr(null);
    setCFieldErrs(undefined);

    const res = await createPledgeAction(slug, {
      donorId: cDonorId,
      fundId: cFundId,
      headId: effectiveHeadId,
      subtypeId: effectiveSubtypeId || null,
      frequency: cFreq,
      amount: amountPoisha!,
      startPeriod: trimText(cStartPeriod),
      endPeriod: cleanEnd || null,
      notes: trimText(cNotes) || null,
    });
    setCPending(false);

    if (!res.ok) {
      setCFieldErrs(res.fieldErrors);
      setCErr(tErr(res.code));
      return;
    }

    setCreateOpen(false);
    setBanner({ kind: 'success', text: t('messages.created') });
    router.refresh();
  };

  const openPaymentSheet = (pledge: PledgeCardDto) => {
    setPayTarget(pledge);
    setPayMode('fifo');
    setPickedPeriodIds([]);
    const suggested =
      pledge.allocatablePeriods.length > 0
        ? pledge.allocatablePeriods[0]!.remainingAmount
        : pledge.amount;
    setPayAmount((suggested / 100).toString());
    setPayPmId(data.paymentMethods[0]?.id ?? '');
    setPayDate(data.today);
    setPayMemo('');
    setPaySlipNumber('');
    setPayAttachment([]);
    setPayUploading(false);
    setPayIdemKey(ulid());
    setPayErr(null);
    setPayFieldErrs(undefined);
  };

  const togglePickedPeriod = (periodId: string) => {
    if (!payTarget) return;
    const next = pickedPeriodIds.includes(periodId)
      ? pickedPeriodIds.filter((id) => id !== periodId)
      : [...pickedPeriodIds, periodId];
    setPickedPeriodIds(next);
    if (next.length > 0) {
      const sumRemaining = next.reduce((acc, id) => {
        const p = payTarget.allocatablePeriods.find((x) => x.id === id);
        return acc + (p?.remainingAmount ?? 0);
      }, 0);
      if (sumRemaining > 0) {
        setPayAmount((sumRemaining / 100).toString());
      }
    }
  };

  const handlePaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget || payPending || payUploading || paySlipInvalid) return;

    const errs: Record<string, string[]> = {};
    const amountPoisha = parsePositiveAmount(payAmount);
    if (!amountPoisha) errs.amount = ['invalidAmount'];
    if (!payPmId) errs.paymentMethodId = ['required'];
    if (payMode === 'pick' && pickedPeriodIds.length === 0) {
      errs.periodIds = ['pickPeriodRequired'];
    }
    if (Object.keys(errs).length > 0) {
      setPayFieldErrs(errs);
      setPayErr(tErr('INVALID_INPUT'));
      return;
    }

    setPayPending(true);
    setPayErr(null);
    setPayFieldErrs(undefined);

    const res = await recordPledgePaymentAction(slug, {
      pledgeId: payTarget.id,
      fundId: payTarget.fundId,
      headId: payTarget.headId,
      paymentMethodId: payPmId,
      amount: amountPoisha!,
      entryDate: payDate,
      memo: trimText(payMemo) || null,
      slipNumber: trimText(paySlipNumber) || null,
      periodIds: payMode === 'pick' ? pickedPeriodIds : undefined,
      idempotencyKey: payIdemKey,
      attachments: payAttachment,
    });
    setPayPending(false);

    if (!res.ok) {
      if (res.code === 'RECEIPT_PAGE_ALREADY_USED' && paySlipCheck.status === 'valid') {
        setExtraUsedPages((prev) => (prev.includes(paySlipCheck.page) ? prev : [...prev, paySlipCheck.page]));
      }
      setPayFieldErrs(res.fieldErrors);
      setPayErr(tErr(res.code));
      return;
    }

    if (paySlipCheck.status === 'valid') {
      setExtraUsedPages((prev) => (prev.includes(paySlipCheck.page) ? prev : [...prev, paySlipCheck.page]));
    }
    setPayTarget(null);
    setBanner(null);
    setPaymentResult({
      replay: res.data.replay,
      amount: res.data.entry.amount,
      allocatedAmount: res.data.allocatedAmount,
      extraDonationAmount: res.data.extraDonationAmount,
      receiptId: res.data.receipt?.id ?? null,
      receiptNo: res.data.receipt?.receiptNo ?? null,
    });
    router.refresh();
  };

  const openAmountSheet = (pledge: PledgeCardDto) => {
    setAmountTarget(pledge);
    setNewAmountStr((pledge.amount / 100).toString());
    setAmountErr(null);
  };

  const handleAmountSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!amountTarget || amountPending) return;

    const amountPoisha = parsePositiveAmount(newAmountStr);
    if (!amountPoisha) {
      setAmountErr(t('fieldErrors.invalidAmount'));
      return;
    }

    setAmountPending(true);
    setAmountErr(null);
    const res = await updatePledgeAmountAction(slug, {
      pledgeId: amountTarget.id,
      amount: amountPoisha,
    });
    setAmountPending(false);

    if (!res.ok) {
      setAmountErr(tErr(res.code));
      return;
    }

    setAmountTarget(null);
    setBanner({ kind: 'success', text: t('messages.amountUpdated') });
    router.refresh();
  };

  const handleStatusConfirm = async () => {
    if (!statusAction || statusPending) return;
    setStatusPending(true);
    setStatusErr(null);

    const payload = { pledgeId: statusAction.pledge.id };
    const res =
      statusAction.kind === 'pause'
        ? await pausePledgeAction(slug, payload)
        : statusAction.kind === 'resume'
          ? await resumePledgeAction(slug, payload)
          : await cancelPledgeAction(slug, payload);

    setStatusPending(false);
    if (!res.ok) {
      setStatusErr(tErr(res.code));
      return;
    }

    const msgKey =
      statusAction.kind === 'pause'
        ? 'messages.paused'
        : statusAction.kind === 'resume'
          ? 'messages.resumed'
          : 'messages.cancelled';
    setStatusAction(null);
    setBanner({ kind: 'success', text: t(msgKey) });
    router.refresh();
  };

  const openReverseSheet = (pmt: PledgePaymentHistoryDto) => {
    setReverseTarget(pmt);
    setReverseReason('');
    setReverseIdemKey(ulid());
    setReverseErr(null);
  };

  const handleReverseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseTarget || reversePending) return;
    const reason = trimText(reverseReason);
    if (!reason) {
      setReverseErr(t('fieldErrors.reasonRequired'));
      return;
    }

    setReversePending(true);
    setReverseErr(null);
    const res = await reverseEntryAction(slug, {
      entryId: reverseTarget.entryId,
      reason,
      idempotencyKey: reverseIdemKey,
    });
    setReversePending(false);

    if (!res.ok) {
      setReverseErr(tErr(res.code));
      return;
    }

    setReverseTarget(null);
    setPaymentResult(null);
    setBanner({ kind: 'success', text: t('messages.reversed') });
    router.refresh();
  };

  const createFieldErr = (field: string): string | null => {
    const code = cFieldErrs?.[field]?.[0];
    if (!code) return null;
    if (
      code === 'required' ||
      code === 'tooLong' ||
      code === 'invalidPeriod' ||
      code === 'endBeforeStart' ||
      code === 'invalidAmount'
    ) {
      return t(`fieldErrors.${code}`);
    }
    return tErr('INVALID_INPUT');
  };

  return (
    <div className="flex flex-col gap-4">
      {!writable && (
        <div
          role="status"
          data-testid="pledges-readonly-notice"
          className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-950"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-700" />
          <span>{t('readOnlyNotice')}</span>
        </div>
      )}

      {banner && (
        <div
          role={banner.kind === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          data-testid="pledges-banner"
          className={cn(
            'flex items-center justify-between gap-3 rounded-xl border p-3.5 text-sm font-medium',
            banner.kind === 'success'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
              : 'border-rose-300 bg-rose-50 text-rose-900',
          )}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 aria-hidden="true" className="size-4 shrink-0" />
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            aria-label={tShell('close')}
            onClick={() => setBanner(null)}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-black/5"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
      )}

      {paymentResult && (
        <div
          role="status"
          aria-live="polite"
          data-testid="pledge-payment-result"
          className="flex flex-col gap-2.5 rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-emerald-950"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 aria-hidden="true" className="size-5 text-emerald-700" />
              <span>{paymentResult.replay ? t('paymentResult.replayTitle') : t('paymentResult.title')}</span>
            </div>
            <button
              type="button"
              aria-label={t('paymentResult.dismiss')}
              onClick={() => setPaymentResult(null)}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-emerald-100"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            {paymentResult.receiptNo && (
              <span className="font-semibold tabular-nums">
                {t('paymentResult.receiptNo', { receiptNo: paymentResult.receiptNo })}
              </span>
            )}
            <span className="tabular-nums">
              {t('paymentResult.allocated', { amount: formatTaka(paymentResult.allocatedAmount, locale) })}
            </span>
            {paymentResult.extraDonationAmount > 0 && (
              <span
                data-testid="pledge-payment-extra-donation"
                className="inline-flex items-center rounded-full border border-brand/30 bg-white px-2.5 py-0.5 text-xs font-semibold text-brand"
              >
                {t('paymentResult.extraDonation', { amount: formatTaka(paymentResult.extraDonationAmount, locale) })}
              </span>
            )}
          </div>
          {paymentResult.receiptId && (
            <div>
              <Link
                href={`/t/${slug}/receipts/${paymentResult.receiptId}`}
                data-testid="pledge-payment-receipt-link"
                className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover"
              >
                <ReceiptText aria-hidden="true" className="size-4" />
                <span>{t('paymentResult.openReceipt')}</span>
              </Link>
            </div>
          )}
        </div>
      )}

      {/* Top toolbar: Search + Year switcher + New pledge */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor={searchId} className="sr-only">
            {t('searchPlaceholder')}
          </label>
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
            <Input
              id={searchId}
              type="search"
              data-testid="pledge-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('searchPlaceholder')}
              className="pl-9"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-xl border border-slate-300 bg-white">
            <button
              type="button"
              aria-label={t('prevYear')}
              data-testid="pledge-prev-year"
              onClick={() => switchYear(-1)}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-l-xl text-slate-700 hover:bg-slate-50 active:bg-slate-100"
            >
              <ChevronLeft aria-hidden="true" className="size-5" />
            </button>
            <span
              data-testid="pledge-current-year"
              aria-label={`${t('yearLabel')}: ${formatNum(data.year)}`}
              className="px-3 text-base font-semibold tabular-nums text-slate-900"
            >
              {formatNum(data.year)}
            </span>
            <button
              type="button"
              aria-label={t('nextYear')}
              data-testid="pledge-next-year"
              onClick={() => switchYear(1)}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-r-xl text-slate-700 hover:bg-slate-50 active:bg-slate-100"
            >
              <ChevronRight aria-hidden="true" className="size-5" />
            </button>
          </div>

          {writable && (
            <Button
              type="button"
              size="lg"
              data-testid="add-pledge-btn"
              onClick={openCreateSheet}
              disabled={data.donors.length === 0 || data.funds.length === 0 || data.heads.length === 0}
              className="w-full sm:w-auto"
            >
              <Plus aria-hidden="true" className="size-4" />
              <span>{t('newPledgeBtn')}</span>
            </Button>
          )}
        </div>
      </div>

      {/* Summary & status filter pills */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('statusFilterLabel')}>
          {(['all', 'active', 'paused', 'cancelled'] as const).map((st) => {
            const active = statusFilter === st;
            const label = st === 'all' ? t('filterAll') : t(`status.${st}`);
            return (
              <button
                key={st}
                type="button"
                data-testid={`pledge-filter-${st}`}
                aria-pressed={active}
                onClick={() => setStatusFilter(st)}
                className={cn(
                  'inline-flex min-h-11 items-center rounded-full border px-3.5 text-sm font-medium transition-colors',
                  active
                    ? 'border-brand bg-brand-soft font-semibold text-brand'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
                )}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600">
          <span className="rounded-full bg-slate-100 px-2.5 py-1 tabular-nums">
            {t('summaryActive', { count: formatNum(activeCount) })}
          </span>
          {totalArrearsPeriods > 0 && (
            <span className="rounded-full bg-rose-50 px-2.5 py-1 text-rose-800 tabular-nums">
              {t('summaryArrears', { count: formatNum(totalArrearsPeriods) })}
            </span>
          )}
        </div>
      </div>

      {data.donors.length === 0 && writable && (
        <EmptyState
          title={t('empty')}
          description={t('needDonorHint')}
          icon={<CalendarCheck aria-hidden="true" className="size-6" />}
          action={
            <Button asChild size="lg">
              <Link href={`/t/${slug}/donors`}>{t('goToDonors')}</Link>
            </Button>
          }
        />
      )}

      {data.donors.length > 0 && visiblePledges.length === 0 && (
        <EmptyState
          title={data.pledges.length === 0 ? t('empty') : t('emptyFiltered')}
          icon={<CalendarCheck aria-hidden="true" className="size-6" />}
          action={
            data.pledges.length === 0 && writable ? (
              <Button type="button" size="lg" onClick={openCreateSheet}>
                <Plus aria-hidden="true" className="size-4" />
                <span>{t('newPledgeBtn')}</span>
              </Button>
            ) : undefined
          }
        />
      )}

      <Button type="button" variant={overdueOnly ? 'default' : 'outline'} className="self-start"
        aria-pressed={overdueOnly} data-testid="pledge-overdue-filter" onClick={() => setOverdueOnly((value) => !value)}>
        {t('overdueOnly')}
      </Button>

      {/* Pledge cards + 12-cell matrix */}
      <ul data-testid="pledge-list" className="flex flex-col gap-4">
        {visiblePledges.map((pl) => {
          const donorDisplay = displayName({ name: pl.donorName, nameBn: pl.donorNameBn }, locale);
          const fundDisplay = displayName({ name: pl.fundName, nameBn: pl.fundNameBn }, locale);
          const headDisplay = displayName({ name: pl.headName, nameBn: pl.headNameBn }, locale);
          const subtypeDisplay = pl.subtypeName
            ? displayName({ name: pl.subtypeName, nameBn: pl.subtypeNameBn }, locale)
            : null;

          return (
            <li
              key={pl.id}
              data-testid={`pledge-card-${pl.id}`}
              className="flex flex-col gap-3.5 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
            >
              {/* Card Header */}
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-semibold text-slate-900">{donorDisplay}</span>
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium tabular-nums text-slate-700">
                      {pl.donorCode}
                    </span>
                    <span
                      data-testid={`pledge-status-${pl.id}`}
                      className={cn(
                        'rounded-full border px-2.5 py-0.5 text-xs font-semibold',
                        pledgeStatusBadgeClass(pl.status),
                      )}
                    >
                      {t(`status.${pl.status}`)}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-slate-700">
                    <span>{fundDisplay}</span>
                    <span> · </span>
                    <span>{headDisplay}</span>
                    {subtypeDisplay ? <span> · {subtypeDisplay}</span> : null}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                    {pl.endPeriod
                      ? t('periodRangeEnd', { start: pl.startPeriod, end: pl.endPeriod })
                      : t('periodRange', { start: pl.startPeriod })}
                  </p>
                </div>

                <div className="flex flex-col items-start gap-1 sm:items-end">
                  <span data-testid={`pledge-amount-${pl.id}`} className="text-base font-bold tabular-nums text-slate-900">
                    {t('perPeriod', {
                      amount: formatTaka(pl.amount, locale),
                      freq: t(`frequency.${pl.frequency}`),
                    })}
                  </span>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {pl.arrearsCount > 0 ? (
                      <span
                        data-testid={`pledge-arrears-${pl.id}`}
                        className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 font-semibold text-rose-800 tabular-nums"
                      >
                        {t('arrearsBadge', {
                          count: formatNum(pl.arrearsCount),
                          amount: formatTaka(pl.arrearsAmount, locale),
                        })}
                      </span>
                    ) : (
                      <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-800">
                        {t('noArrears')}
                      </span>
                    )}
                    <span className="text-slate-600 tabular-nums">
                      {t('totalPaidLabel', { amount: formatTaka(pl.totalPaid, locale) })}
                    </span>
                  </div>
                </div>
              </div>

              <details className="rounded-lg border border-slate-200 p-2">
                <summary className="min-h-10 cursor-pointer px-2 py-2 text-sm font-medium text-brand">
                  {t('periodDetails')}
                </summary>
              {/* 12-cell matrix (monthly) or yearly cell */}
              {pl.frequency === 'monthly' ? (
                <div
                  role="group"
                  aria-label={`${donorDisplay} — ${formatNum(data.year)}`}
                  data-testid={`pledge-matrix-${pl.id}`}
                  className="grid grid-cols-4 gap-1.5 sm:grid-cols-6 lg:grid-cols-12"
                >
                  {pl.cells.map((cell) => {
                    const mInfo = monthByPeriod.get(cell.period);
                    const shortLabel = mInfo?.shortLabel ?? cell.period.slice(5);
                    const longLabel = mInfo ? `${mInfo.longLabel} ${formatNum(data.year)}` : cell.period;
                    const statusLabel = t(`cellStatus.${cell.status}`);
                    const ariaText = t('cellAria', {
                      period: longLabel,
                      status: statusLabel,
                      paid: formatTaka(cell.paidAmount, locale),
                      due: formatTaka(cell.dueAmount, locale),
                    });

                    return (
                      <div
                        key={cell.period}
                        data-testid={`pledge-cell-${pl.id}-${cell.period}`}
                        data-status={cell.status}
                        aria-label={ariaText}
                        title={ariaText}
                        className={cn(
                          'flex flex-col items-center justify-center rounded-lg border px-1.5 py-1.5 text-center',
                          cellClasses(cell.status),
                        )}
                      >
                        <span className="text-[11px] font-medium leading-tight">{shortLabel}</span>
                        <div className="mt-0.5 text-xs leading-none">
                          <CellIcon status={cell.status} />
                        </div>
                        {cell.status === 'partial' && (
                          <span className="mt-0.5 max-w-full truncate text-[10px] font-semibold tabular-nums">
                            {formatTaka(cell.paidAmount, locale)}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div data-testid={`pledge-matrix-${pl.id}`} className="flex flex-wrap gap-2">
                  {pl.cells.map((cell) => {
                    const statusLabel = t(`cellStatus.${cell.status}`);
                    const ariaText = t('cellAria', {
                      period: cell.period,
                      status: statusLabel,
                      paid: formatTaka(cell.paidAmount, locale),
                      due: formatTaka(cell.dueAmount, locale),
                    });
                    return (
                      <div
                        key={cell.period}
                        data-testid={`pledge-cell-${pl.id}-${cell.period}`}
                        data-status={cell.status}
                        aria-label={ariaText}
                        className={cn(
                          'inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium',
                          cellClasses(cell.status),
                        )}
                      >
                        <span className="tabular-nums font-semibold">{formatNum(Number(cell.period))}</span>
                        <CellIcon status={cell.status} />
                        <span>{statusLabel}</span>
                        {cell.dueAmount > 0 && (
                          <span className="text-xs tabular-nums">
                            ({formatTaka(cell.paidAmount, locale)} / {formatTaka(cell.dueAmount, locale)})
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              </details>

              {/* Actions */}
              {writable && (
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                  {pl.status === 'active' && (
                    <Button
                      type="button"
                      size="default"
                      data-testid={`pledge-pay-${pl.id}`}
                      onClick={() => openPaymentSheet(pl)}
                      disabled={data.paymentMethods.length === 0}
                    >
                      <Coins aria-hidden="true" className="size-4" />
                      <span>{t('actions.recordPayment')}</span>
                    </Button>
                  )}

                  {(pl.status === 'active' || pl.status === 'paused') && (
                    <Button
                      type="button"
                      variant="outline"
                      size="default"
                      data-testid={`pledge-edit-amount-${pl.id}`}
                      onClick={() => openAmountSheet(pl)}
                    >
                      <Pencil aria-hidden="true" className="size-4" />
                      <span>{t('actions.updateAmount')}</span>
                    </Button>
                  )}

                  {pl.status === 'active' && (
                    <Button
                      type="button"
                      variant="outline"
                      size="default"
                      data-testid={`pledge-pause-${pl.id}`}
                      onClick={() => {
                        setStatusErr(null);
                        setStatusAction({ pledge: pl, kind: 'pause' });
                      }}
                    >
                      <PauseCircle aria-hidden="true" className="size-4" />
                      <span>{t('actions.pause')}</span>
                    </Button>
                  )}

                  {pl.status === 'paused' && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="default"
                      data-testid={`pledge-resume-${pl.id}`}
                      onClick={() => {
                        setStatusErr(null);
                        setStatusAction({ pledge: pl, kind: 'resume' });
                      }}
                    >
                      <PlayCircle aria-hidden="true" className="size-4" />
                      <span>{t('actions.resume')}</span>
                    </Button>
                  )}

                  {(pl.status === 'active' || pl.status === 'paused') && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="default"
                      data-testid={`pledge-cancel-${pl.id}`}
                      onClick={() => {
                        setStatusErr(null);
                        setStatusAction({ pledge: pl, kind: 'cancel' });
                      }}
                      className="text-rose-700 hover:bg-rose-50 hover:text-rose-800"
                    >
                      <XCircle aria-hidden="true" className="size-4" />
                      <span>{t('actions.cancel')}</span>
                    </Button>
                  )}
                </div>
              )}

              {/* Recent payments with receipt links & reversal */}
              {pl.recentPayments.length > 0 && (
                <div className="flex flex-col gap-1.5 rounded-xl bg-slate-50/80 p-3">
                  <p className="text-xs font-semibold text-slate-600">{t('recentPaymentsTitle')}</p>
                  <ul className="flex flex-col gap-2">
                    {pl.recentPayments.map((pmt) => (
                      <li
                        key={pmt.entryId}
                        data-testid={`pledge-payment-row-${pmt.entryId}`}
                        className="flex flex-wrap items-center justify-between gap-2 text-sm"
                      >
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <Money
                            value={pmt.amount}
                            locale={locale}
                            kind="income"
                            kindLabel={tUi('moneyKind.income')}
                            className={pmt.isVoided ? 'line-through opacity-60' : undefined}
                          />
                          <span className="text-xs tabular-nums text-slate-600">{pmt.entryDate}</span>
                          {pmt.receiptNo && (
                            <span className="text-xs font-medium tabular-nums text-slate-700">{pmt.receiptNo}</span>
                          )}
                          {pmt.coveredPeriods.length > 0 && (
                            <span className="text-xs text-slate-600 tabular-nums">
                              [{pmt.coveredPeriods.join(', ')}]
                            </span>
                          )}
                          {pmt.extraDonationAmount > 0 && (
                            <span className="rounded-full bg-brand-soft px-2 py-0.5 text-xs font-semibold text-brand">
                              {t('extraDonationBadge', { amount: formatTaka(pmt.extraDonationAmount, locale) })}
                            </span>
                          )}
                          {pmt.isVoided && (
                            <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-800">
                              {t('voidedBadge')}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {pmt.receiptId && (
                            <Link
                              href={`/t/${slug}/receipts/${pmt.receiptId}`}
                              data-testid={`pledge-receipt-link-${pmt.receiptId}`}
                              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-800 hover:bg-slate-50"
                            >
                              <ReceiptText aria-hidden="true" className="size-3.5 text-brand" />
                              <span>{t('viewReceipt')}</span>
                            </Link>
                          )}
                          {pmt.canReverse && writable && (
                            <Button
                              type="button"
                              variant="outline"
                              size="default"
                              data-testid={`pledge-reverse-pmt-${pmt.entryId}`}
                              onClick={() => openReverseSheet(pmt)}
                              className="text-xs text-rose-700 border-rose-200 hover:bg-rose-50"
                            >
                              <RotateCcw aria-hidden="true" className="size-3.5" />
                              <span>{t('reversePaymentBtn')}</span>
                            </Button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {/* 1. Create Pledge BottomSheet */}
      <BottomSheet
        open={createOpen}
        onClose={() => !cPending && setCreateOpen(false)}
        title={t('createSheet.title')}
        description={t('createSheet.desc')}
        closeLabel={tShell('close')}
      >
        <form onSubmit={handleCreateSubmit} className="flex flex-col gap-4 pb-2" noValidate>
          {cErr && <ErrorState title={cErr} />}

          <div className="flex flex-col gap-1.5">
            <SearchablePicker
              label={t('createSheet.donorLabel')}
              testId="pledge-create-donor"
              value={cDonorId}
              onChange={setCDonorId}
              required
              options={data.donors.map((donor) => ({
                id: donor.id, label: `${displayName(donor, locale)} (${donor.donorCode})`,
                detail: donor.mobile, search: [donor.name, donor.nameBn, donor.donorCode],
              }))}
            />
            {createFieldErr('donorId') && <p className="text-xs text-rose-700">{createFieldErr('donorId')}</p>}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={fundFieldId} className="text-sm font-medium text-slate-800">
              {t('createSheet.fundLabel')}
            </label>
            <select
              id={fundFieldId}
              data-testid="pledge-create-fund"
              value={cFundId}
              onChange={(e) => setCFundId(e.target.value)}
              className={selectClass}
            >
              {data.funds.map((f) => (
                <option key={f.id} value={f.id}>
                  {displayName(f, locale)} ({f.code})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={headFieldId} className="text-sm font-medium text-slate-800">
              {t('createSheet.headLabel')}
            </label>
            {headsForFund.length === 0 ? (
              <p className="text-sm text-rose-700">{t('createSheet.noHeads')}</p>
            ) : (
              <select
                id={headFieldId}
                data-testid="pledge-create-head"
                value={effectiveHeadId}
                onChange={(e) => setCHeadId(e.target.value)}
                className={selectClass}
              >
                {headsForFund.map((h) => (
                  <option key={h.id} value={h.id}>
                    {displayName(h, locale)}
                  </option>
                ))}
              </select>
            )}
          </div>

          {subtypesForHead.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={subtypeFieldId} className="text-sm font-medium text-slate-800">
                {t('createSheet.subtypeLabel')}
              </label>
              <select
                id={subtypeFieldId}
                data-testid="pledge-create-subtype"
                value={effectiveSubtypeId}
                onChange={(e) => setCSubtypeId(e.target.value)}
                className={selectClass}
              >
                <option value="">{t('createSheet.noSubtype')}</option>
                {subtypesForHead.map((s) => (
                  <option key={s.id} value={s.id}>
                    {displayName(s, locale)}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-slate-800">{t('createSheet.frequencyLabel')}</span>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t('createSheet.frequencyLabel')}>
              {(['monthly', 'yearly'] as const).map((freq) => {
                const selected = cFreq === freq;
                return (
                  <button
                    key={freq}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`pledge-freq-${freq}`}
                    onClick={() => handleFrequencyChange(freq)}
                    className={cn(
                      'min-h-12 rounded-xl border px-3 text-sm font-semibold transition-colors',
                      selected
                        ? 'border-brand bg-brand-soft text-brand'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
                    )}
                  >
                    {t(`frequency.${freq}`)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={amountFieldId} className="text-sm font-medium text-slate-800">
              {t('createSheet.amountLabel')}
            </label>
            <Input
              id={amountFieldId}
              data-testid="pledge-create-amount"
              inputMode="decimal"
              value={cAmount}
              onChange={(e) => setCAmount(e.target.value)}
              placeholder={t('createSheet.amountPlaceholder')}
              aria-invalid={createFieldErr('amount') ? 'true' : undefined}
            />
            {createFieldErr('amount') && <p className="text-xs text-rose-700">{createFieldErr('amount')}</p>}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={startFieldId} className="text-sm font-medium text-slate-800">
                {t('createSheet.startPeriodLabel')}
              </label>
              <Input
                id={startFieldId}
                data-testid="pledge-create-start"
                value={cStartPeriod}
                onChange={(e) => setCStartPeriod(e.target.value)}
                placeholder={cFreq === 'monthly' ? '2026-01' : '2026'}
                aria-invalid={createFieldErr('startPeriod') ? 'true' : undefined}
              />
              <p className="text-xs text-slate-500">
                {cFreq === 'monthly' ? t('createSheet.startPeriodHintMonthly') : t('createSheet.startPeriodHintYearly')}
              </p>
              {createFieldErr('startPeriod') && <p className="text-xs text-rose-700">{createFieldErr('startPeriod')}</p>}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={endFieldId} className="text-sm font-medium text-slate-800">
                {t('createSheet.endPeriodLabel')}
              </label>
              <Input
                id={endFieldId}
                data-testid="pledge-create-end"
                value={cEndPeriod}
                onChange={(e) => setCEndPeriod(e.target.value)}
                placeholder={cFreq === 'monthly' ? '2026-12' : '2027'}
                aria-invalid={createFieldErr('endPeriod') ? 'true' : undefined}
              />
              <p className="text-xs text-slate-500">{t('createSheet.endPeriodHint')}</p>
              {createFieldErr('endPeriod') && <p className="text-xs text-rose-700">{createFieldErr('endPeriod')}</p>}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={notesFieldId} className="text-sm font-medium text-slate-800">
              {t('createSheet.notesLabel')}
            </label>
            <Input
              id={notesFieldId}
              data-testid="pledge-create-notes"
              value={cNotes}
              onChange={(e) => setCNotes(e.target.value)}
              placeholder={t('createSheet.notesPlaceholder')}
            />
          </div>

          <Button type="submit" size="lg" data-testid="pledge-create-submit" disabled={cPending || headsForFund.length === 0}>
            {cPending ? t('createSheet.submitting') : t('createSheet.submit')}
          </Button>
        </form>
      </BottomSheet>

      {/* 2. Record Payment BottomSheet */}
      <BottomSheet
        open={payTarget !== null}
        onClose={() => !payPending && setPayTarget(null)}
        title={t('paymentSheet.title')}
        description={t('paymentSheet.desc')}
        closeLabel={tShell('close')}
      >
        {payTarget && (
          <form onSubmit={handlePaymentSubmit} className="flex flex-col gap-4 pb-2" noValidate>
            <div className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-sm font-medium text-slate-800">
              {t('paymentSheet.pledgeSummary', {
                donor: displayName({ name: payTarget.donorName, nameBn: payTarget.donorNameBn }, locale),
                fund: displayName({ name: payTarget.fundName, nameBn: payTarget.fundNameBn }, locale),
                head: displayName({ name: payTarget.headName, nameBn: payTarget.headNameBn }, locale),
              })}
            </div>

            {payErr && <ErrorState title={payErr} />}

            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium text-slate-800">{t('paymentSheet.modeLabel')}</span>
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t('paymentSheet.modeLabel')}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={payMode === 'fifo'}
                  data-testid="pledge-pay-mode-fifo"
                  onClick={() => setPayMode('fifo')}
                  className={cn(
                    'min-h-12 rounded-xl border px-3 text-sm font-semibold transition-colors',
                    payMode === 'fifo'
                      ? 'border-brand bg-brand-soft text-brand'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
                  )}
                >
                  {t('paymentSheet.modeFifo')}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={payMode === 'pick'}
                  data-testid="pledge-pay-mode-pick"
                  onClick={() => setPayMode('pick')}
                  className={cn(
                    'min-h-12 rounded-xl border px-3 text-sm font-semibold transition-colors',
                    payMode === 'pick'
                      ? 'border-brand bg-brand-soft text-brand'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
                  )}
                >
                  {t('paymentSheet.modePick')}
                </button>
              </div>
            </div>

            {payMode === 'pick' && (
              <div className="flex flex-col gap-2">
                <span className="text-sm font-medium text-slate-800">{t('paymentSheet.pickPeriodsLabel')}</span>
                {payTarget.allocatablePeriods.length === 0 ? (
                  <p className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                    {t('paymentSheet.noPickablePeriods')}
                  </p>
                ) : (
                  <ul className="flex max-h-48 flex-col gap-1.5 overflow-y-auto pr-1">
                    {payTarget.allocatablePeriods.map((pp) => {
                      const checked = pickedPeriodIds.includes(pp.id);
                      return (
                        <li key={pp.id}>
                          <label className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 hover:bg-slate-50">
                            <span className="flex items-center gap-2.5 text-sm font-medium text-slate-900">
                              <input
                                type="checkbox"
                                data-testid={`pledge-pick-period-${pp.period}`}
                                checked={checked}
                                onChange={() => togglePickedPeriod(pp.id)}
                                className="size-4 accent-brand"
                              />
                              <span className="tabular-nums">{pp.period}</span>
                            </span>
                            <span className="text-xs font-semibold tabular-nums text-slate-600">
                              {t('paymentSheet.periodRemaining', { amount: formatTaka(pp.remainingAmount, locale) })}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {payFieldErrs?.periodIds?.[0] && (
                  <p className="text-xs text-rose-700">{t('fieldErrors.pickPeriodRequired')}</p>
                )}
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label htmlFor={payAmountId} className="text-sm font-medium text-slate-800">
                {t('paymentSheet.amountLabel')}
              </label>
              <Input
                id={payAmountId}
                data-testid="pledge-pay-amount"
                inputMode="decimal"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                placeholder={t('paymentSheet.amountPlaceholder')}
                aria-invalid={payFieldErrs?.amount ? 'true' : undefined}
              />
              {payFieldErrs?.amount?.[0] && (
                <p className="text-xs text-rose-700">{t('fieldErrors.invalidAmount')}</p>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={payMethodId} className="text-sm font-medium text-slate-800">
                  {t('paymentSheet.paymentMethodLabel')}
                </label>
                <select
                  id={payMethodId}
                  data-testid="pledge-pay-method"
                  value={payPmId}
                  onChange={(e) => setPayPmId(e.target.value)}
                  className={selectClass}
                >
                  {data.paymentMethods.map((pm) => (
                    <option key={pm.id} value={pm.id}>
                      {pm.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={payDateId} className="text-sm font-medium text-slate-800">
                  {t('paymentSheet.dateLabel')}
                </label>
                <Input
                  id={payDateId}
                  type="date"
                  data-testid="pledge-pay-date"
                  value={payDate}
                  min={data.minDate}
                  max={data.today}
                  onChange={(e) => setPayDate(e.target.value)}
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={payMemoId} className="text-sm font-medium text-slate-800">
                {t('paymentSheet.memoLabel')}
              </label>
              <Input
                id={payMemoId}
                data-testid="pledge-pay-memo"
                value={payMemo}
                onChange={(e) => setPayMemo(e.target.value)}
                placeholder={t('paymentSheet.memoPlaceholder')}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="grid gap-1.5 text-sm font-medium text-slate-800">
                {t('paymentSheet.slipNumber')}
                <Input
                  data-testid="pledge-pay-slip-number"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={10}
                  disabled={!writable || payPending || !hasActiveBooks}
                  aria-invalid={paySlipInvalid ? 'true' : undefined}
                  value={paySlipNumber}
                  onChange={(event) => setPaySlipNumber(event.target.value)}
                />
              </label>
              {!hasActiveBooks ? (
                <p data-testid="pledge-slip-book-hint" className="text-xs text-slate-600">
                  {t('paymentSheet.slipNoActiveBook')}
                </p>
              ) : paySlipCheck.status === 'valid' ? (
                <p data-testid="pledge-slip-book-hint" aria-live="polite" className="text-xs font-medium text-brand">
                  {t('paymentSheet.slipBookMatched', { book: localizeDigits(paySlipCheck.bookNumber, locale) })}
                </p>
              ) : null}
              {paySlipErrorText && (
                <p role="alert" data-testid="pledge-slip-book-error" className="text-xs font-medium text-expense">
                  {paySlipErrorText}
                </p>
              )}
            </div>
            <AttachmentPicker key={payIdemKey} slug={slug} entryKey={payIdemKey} maxFiles={1}
              disabled={payPending} onUploadingChange={setPayUploading} onUploaded={setPayAttachment}
              onRemoved={() => setPayAttachment([])} />
            <Button type="submit" size="lg" data-testid="pledge-pay-submit" disabled={payPending || payUploading || paySlipInvalid}>
              {payPending ? t('paymentSheet.submitting') : t('paymentSheet.submit')}
            </Button>
          </form>
        )}
      </BottomSheet>

      {/* 3. Update Amount BottomSheet */}
      <BottomSheet
        open={amountTarget !== null}
        onClose={() => !amountPending && setAmountTarget(null)}
        title={t('amountSheet.title')}
        description={t('amountSheet.desc')}
        closeLabel={tShell('close')}
      >
        {amountTarget && (
          <form onSubmit={handleAmountSubmit} className="flex flex-col gap-4 pb-2" noValidate>
            <p className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-sm font-medium text-slate-700 tabular-nums">
              {t('amountSheet.currentAmount', { amount: formatTaka(amountTarget.amount, locale) })}
            </p>
            {amountErr && <ErrorState title={amountErr} />}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={updateAmountId} className="text-sm font-medium text-slate-800">
                {t('amountSheet.newAmountLabel')}
              </label>
              <Input
                id={updateAmountId}
                data-testid="pledge-update-amount-input"
                inputMode="decimal"
                value={newAmountStr}
                onChange={(e) => setNewAmountStr(e.target.value)}
              />
            </div>
            <Button type="submit" size="lg" data-testid="pledge-update-amount-submit" disabled={amountPending}>
              {amountPending ? t('amountSheet.submitting') : t('amountSheet.submit')}
            </Button>
          </form>
        )}
      </BottomSheet>

      {/* 4. Pause / Resume / Cancel Confirmation BottomSheet */}
      <BottomSheet
        open={statusAction !== null}
        onClose={() => !statusPending && setStatusAction(null)}
        title={
          statusAction?.kind === 'pause'
            ? t('statusSheet.pauseTitle')
            : statusAction?.kind === 'resume'
              ? t('statusSheet.resumeTitle')
              : t('statusSheet.cancelTitle')
        }
        description={
          statusAction?.kind === 'pause'
            ? t('statusSheet.pauseDesc')
            : statusAction?.kind === 'resume'
              ? t('statusSheet.resumeDesc')
              : t('statusSheet.cancelDesc')
        }
        closeLabel={tShell('close')}
      >
        {statusAction && (
          <div className="flex flex-col gap-4 pb-2">
            {statusErr && <ErrorState title={statusErr} />}
            <Button
              type="button"
              size="lg"
              variant={statusAction.kind === 'cancel' ? 'destructive' : 'default'}
              data-testid="pledge-status-confirm-btn"
              onClick={handleStatusConfirm}
              disabled={statusPending}
            >
              {statusPending
                ? t('statusSheet.submitting')
                : statusAction.kind === 'pause'
                  ? t('statusSheet.pauseConfirm')
                  : statusAction.kind === 'resume'
                    ? t('statusSheet.resumeConfirm')
                    : t('statusSheet.cancelConfirm')}
            </Button>
          </div>
        )}
      </BottomSheet>

      {/* 5. Reverse Pledge Payment BottomSheet */}
      <BottomSheet
        open={reverseTarget !== null}
        onClose={() => !reversePending && setReverseTarget(null)}
        title={t('reverseSheet.title')}
        description={t('reverseSheet.desc')}
        closeLabel={tShell('close')}
      >
        {reverseTarget && (
          <form onSubmit={handleReverseSubmit} className="flex flex-col gap-4 pb-2" noValidate>
            {reverseErr && <ErrorState title={reverseErr} />}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={reverseReasonId} className="text-sm font-medium text-slate-800">
                {t('reverseSheet.reasonLabel')}
              </label>
              <Input
                id={reverseReasonId}
                data-testid="pledge-reverse-reason-input"
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder={t('reverseSheet.reasonPlaceholder')}
              />
            </div>
            <Button
              type="submit"
              size="lg"
              variant="destructive"
              data-testid="pledge-reverse-confirm-btn"
              disabled={reversePending}
            >
              {reversePending ? t('reverseSheet.submitting') : t('reverseSheet.submit')}
            </Button>
          </form>
        )}
      </BottomSheet>
    </div>
  );
}

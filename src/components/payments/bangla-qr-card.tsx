import { QrCode } from 'lucide-react';
import { buildQrSvgPath } from '@/lib/qr';
import { cn } from '@/lib/utils';
import type { BanglaQrDisplayDto } from '@/server/payments/banglaqr';

export interface BanglaQrCardProps {
  item: BanglaQrDisplayDto;
  typeLabel?: string;
  accountLabel?: string;
  scanHint?: string;
  className?: string;
}

const DEFAULT_TYPE_LABELS: Readonly<Record<BanglaQrDisplayDto['type'], string>> = {
  bangla_qr: 'Bangla QR',
  bkash: 'bKash',
  nagad: 'Nagad',
};

/**
 * CSP-safe static merchant Bangla QR / MFS card using `buildQrSvgPath` (zero inline `style=`).
 * Pure isomorphic component usable in both RSC (receipts, donor portal) and client workspaces.
 */
export function BanglaQrCard({
  item,
  typeLabel,
  accountLabel,
  scanHint,
  className,
}: BanglaQrCardProps) {
  const qr = buildQrSvgPath(item.qrPayload);
  const badge = typeLabel ?? DEFAULT_TYPE_LABELS[item.type];

  return (
    <article
      data-testid={`bangla-qr-card-${item.paymentMethodId}`}
      className={cn(
        'flex flex-col items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-center shadow-xs',
        className,
      )}
    >
      <div className="flex w-full items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-2.5 py-1 text-xs font-semibold text-brand">
          <QrCode aria-hidden="true" className="size-3.5 shrink-0" />
          <span>{badge}</span>
        </span>
        <span className="truncate text-sm font-semibold text-slate-900">{item.label}</span>
      </div>

      <svg
        role="img"
        aria-label={`${item.label} QR`}
        data-testid={`bangla-qr-svg-${item.paymentMethodId}`}
        viewBox={`0 0 ${qr.size} ${qr.size}`}
        className="size-36 rounded-xl border border-slate-200 bg-white p-2 text-slate-900"
      >
        <path d={qr.path} fill="currentColor" />
      </svg>

      <div className="flex w-full flex-col gap-1">
        {item.accountNumber && (
          <p className="text-sm font-semibold tabular-nums text-slate-900">
            {accountLabel ? `${accountLabel}: ` : ''}
            <span data-testid={`bangla-qr-account-${item.paymentMethodId}`}>{item.accountNumber}</span>
          </p>
        )}
        <p className="text-xs text-slate-600">{item.details}</p>
        {scanHint && <p className="text-xs text-slate-500">{scanHint}</p>}
      </div>
    </article>
  );
}

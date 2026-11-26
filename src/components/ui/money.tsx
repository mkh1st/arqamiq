import { ArrowLeftRight, Package, TrendingDown, TrendingUp } from 'lucide-react';
import { formatTaka } from '@/lib/money';
import { cn } from '@/lib/utils';

export type MoneyKind = 'income' | 'expense' | 'transfer' | 'goods' | 'neutral';

export interface MoneyProps {
  /** Amount in integer poisha. Negative values render magnitude with minus unless neutral. */
  value: number;
  locale: 'bn' | 'en';
  kind?: MoneyKind;
  /** Accessible label prefix (e.g. from `t('ui.moneyKind.<kind>')`). */
  kindLabel?: string;
  showSign?: boolean;
  showIcon?: boolean;
  className?: string;
}

const KIND_STYLES: Record<MoneyKind, string> = {
  income: 'text-income',
  expense: 'text-expense',
  transfer: 'text-transfer',
  goods: 'text-goods',
  neutral: 'text-slate-900',
};

const DEFAULT_SIGN: Record<MoneyKind, string> = {
  income: '+',
  expense: '−',
  transfer: '',
  goods: '',
  neutral: '',
};

/**
 * Formats integer poisha with semantic colour + sign + icon (never colour alone) and `tabular-nums`.
 * Works cleanly in both Server and Client Components with zero client JS overhead.
 */
export function Money({
  value,
  locale,
  kind = 'neutral',
  kindLabel,
  showSign = kind === 'income' || kind === 'expense',
  showIcon = kind !== 'neutral',
  className,
}: MoneyProps) {
  const isNeg = value < 0;
  const formatted = formatTaka(Math.abs(value), locale);
  const sign = isNeg ? '−' : showSign ? DEFAULT_SIGN[kind] : '';

  const Icon =
    kind === 'income'
      ? TrendingUp
      : kind === 'expense'
        ? TrendingDown
        : kind === 'transfer'
          ? ArrowLeftRight
          : kind === 'goods'
            ? Package
            : null;

  const ariaLabel = kindLabel ? `${kindLabel}: ${sign}${formatted}` : undefined;

  return (
    <span
      data-testid="money-value"
      data-kind={kind}
      aria-label={ariaLabel}
      className={cn('inline-flex items-center gap-1 font-semibold tabular-nums whitespace-nowrap', KIND_STYLES[kind], className)}
    >
      {showIcon && Icon && <Icon aria-hidden="true" className="size-4 shrink-0" />}
      <span dir="ltr">
        {sign}
        {formatted}
      </span>
    </span>
  );
}

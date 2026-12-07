'use client';

import { Banknote, Check, Lock, Package } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { displayName } from '@/lib/display-name';

export interface FundPillItem {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isRestricted: boolean;
}

export interface FundPillsProps {
  funds: FundPillItem[];
  value: string;
  onChange: (fundId: string) => void;
  locale: 'bn' | 'en';
  label?: string;
  className?: string;
  compact?: boolean;
}

/**
 * Horizontal pill selector for institution funds (AGENT_SKILLS §4).
 * Colour is paired with a check icon + bold active state and explicit lock indicator for restricted funds.
 */
export function LocalizedFundPills({ funds, value, onChange, locale, label, className, compact, fundLabel, restrictedLabel }: FundPillsProps & {
  fundLabel: string;
  restrictedLabel: string;
}) {

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (funds.length <= 1) return;
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (index + 1) % funds.length;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (index - 1 + funds.length) % funds.length;
    if (next < 0) return;
    e.preventDefault();
    const target = funds[next];
    if (!target) return;
    onChange(target.id);
    const siblings = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    siblings?.[next]?.focus();
  }

  const compactCols =
    funds.length <= 1 ? 'grid-cols-1' : funds.length === 2 ? 'grid-cols-2' : 'grid-cols-3';

  return (
    <div
      role="radiogroup"
      aria-label={label ?? fundLabel}
      data-testid="fund-pills"
      className={[
        compact ? `grid ${compactCols} gap-1.5 sm:flex sm:flex-wrap sm:gap-2` : 'flex gap-2 overflow-x-auto pb-1',
        className,
      ]
        .join(' ')
        .trimEnd()}
    >
      {funds.map((fund, i) => {
        const selected = fund.id === value;
        const name = displayName({ name: fund.name, nameBn: fund.nameBn }, locale);
        return (
          <button
            key={fund.id}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={compact && fund.isRestricted ? `${name}, ${restrictedLabel}` : undefined}
            tabIndex={selected ? 0 : -1}
            data-testid={`fund-pill-${fund.code}`}
            onClick={() => onChange(fund.id)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={[
              'inline-flex min-h-11 items-center justify-center border font-medium transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              compact
                ? 'w-full min-w-0 gap-1 rounded-xl px-1.5 py-1 text-center text-[11px] leading-tight sm:w-auto sm:rounded-full sm:px-3 sm:text-[13px]'
                : 'shrink-0 gap-2 rounded-full px-4 py-2 text-sm',
              selected
                ? 'border-brand bg-brand text-white shadow-xs'
                : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50',
            ].join(' ')}
          >
            {selected && !compact && <Check aria-hidden="true" className="size-4 shrink-0" />}
            <span className={compact ? 'min-w-0 truncate' : undefined}>{name}</span>
            {fund.isRestricted && (
              <span
                className={[
                  compact ? 'inline-flex shrink-0 items-center rounded-full p-0.5' : 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
                  selected ? 'bg-white/20 text-white' : 'bg-accent-soft text-amber-900',
                ].join(' ')}
              >
                <Lock aria-hidden="true" className="size-3" />
                {!compact && <span>{restrictedLabel}</span>}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export type EntryMode = 'money' | 'goods';

export interface ModeToggleProps {
  value: EntryMode;
  onChange: (mode: EntryMode) => void;
  label?: string;
  className?: string;
  compact?: boolean;
}

/** Segmented Cash (৳) vs Goods (পণ্য) switcher for entry and reporting screens. */
export function LocalizedModeToggle({ value, onChange, label, className, compact, modeLabel, moneyLabel, goodsLabel }: ModeToggleProps & {
  modeLabel: string;
  moneyLabel: string;
  goodsLabel: string;
}) {

  const options: { id: EntryMode; label: string; Icon: typeof Banknote }[] = [
    { id: 'money', label: moneyLabel, Icon: Banknote },
    { id: 'goods', label: goodsLabel, Icon: Package },
  ];

  return (
    <div
      role="radiogroup"
      aria-label={label ?? modeLabel}
      data-testid="mode-toggle"
      className={['grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1', className].join(' ').trimEnd()}
    >
      {options.map(({ id, label: optLabel, Icon }) => {
        const selected = value === id;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={selected}
            data-testid={`mode-toggle-${id}`}
            onClick={() => onChange(id)}
            className={[
              'inline-flex min-h-11 items-center justify-center rounded-lg font-semibold transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              compact ? 'gap-1 whitespace-nowrap px-1.5 text-[13px]' : 'gap-2 px-3 text-sm',
              selected
                ? id === 'goods'
                  ? 'bg-goods text-white shadow-xs'
                  : 'bg-brand text-white shadow-xs'
                : 'text-slate-700 hover:text-slate-900',
            ].join(' ')}
          >
            <Icon aria-hidden="true" className={compact ? 'size-3.5 shrink-0' : 'size-4 shrink-0'} />
            <span>{optLabel}</span>
          </button>
        );
      })}
    </div>
  );
}

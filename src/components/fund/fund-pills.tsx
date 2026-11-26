'use client';

import { Banknote, Check, Lock, Package } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { KeyboardEvent } from 'react';
import { displayName } from '@/lib/display-name';
import { cn } from '@/lib/utils';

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
}

/**
 * Horizontal pill selector for institution funds (AGENT_SKILLS §4).
 * Colour is paired with a check icon + bold active state and explicit lock indicator for restricted funds.
 */
export function FundPills({ funds, value, onChange, locale, label, className }: FundPillsProps) {
  const t = useTranslations('ui');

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

  return (
    <div
      role="radiogroup"
      aria-label={label ?? t('fundLabel')}
      data-testid="fund-pills"
      className={cn('flex gap-2 overflow-x-auto pb-1', className)}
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
            tabIndex={selected ? 0 : -1}
            data-testid={`fund-pill-${fund.code}`}
            onClick={() => onChange(fund.id)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              'inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              selected
                ? 'border-brand bg-brand text-white shadow-xs'
                : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50',
            )}
          >
            {selected && <Check aria-hidden="true" className="size-4 shrink-0" />}
            <span>{name}</span>
            {fund.isRestricted && (
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
                  selected ? 'bg-white/20 text-white' : 'bg-accent-soft text-amber-900',
                )}
              >
                <Lock aria-hidden="true" className="size-3" />
                <span>{t('restricted')}</span>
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
}

/** Segmented Cash (৳) vs Goods (পণ্য) switcher for entry and reporting screens. */
export function ModeToggle({ value, onChange, label, className }: ModeToggleProps) {
  const t = useTranslations('ui');

  const options: { id: EntryMode; label: string; Icon: typeof Banknote }[] = [
    { id: 'money', label: t('modes.money'), Icon: Banknote },
    { id: 'goods', label: t('modes.goods'), Icon: Package },
  ];

  return (
    <div
      role="radiogroup"
      aria-label={label ?? t('modeLabel')}
      data-testid="mode-toggle"
      className={cn('grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1', className)}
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
            className={cn(
              'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              selected
                ? id === 'goods'
                  ? 'bg-goods text-white shadow-xs'
                  : 'bg-brand text-white shadow-xs'
                : 'text-slate-700 hover:text-slate-900',
            )}
          >
            <Icon aria-hidden="true" className="size-4 shrink-0" />
            <span>{optLabel}</span>
          </button>
        );
      })}
    </div>
  );
}

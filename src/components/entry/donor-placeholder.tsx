'use client';

import { User } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import { Input } from '@/components/ui/input';

/**
 * Interim Donor/Payer input for P4-S02; full donor search + quick-add sheet arrives in P6-S01.
 */
export function DonorPlaceholder({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}) {
  const t = useTranslations('entry');
  const id = useId();

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-800">
        <User aria-hidden="true" className="size-4 text-slate-500" />
        <span>{t('payerLabel')}</span>
      </label>
      <Input
        id={id}
        type="text"
        value={value}
        disabled={disabled}
        maxLength={120}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t('payerPlaceholder')}
        className="h-12 text-base"
      />
      <p className="text-xs text-slate-500">{t('donorPlaceholderHint')}</p>
    </div>
  );
}

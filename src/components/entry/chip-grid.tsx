'use client';

import { Check, Search } from 'lucide-react';
import { useState } from 'react';
import { displayName } from '@/lib/display-name';
import { cn } from '@/lib/utils';

export interface ChipOption {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
}

export interface ChipGridProps {
  items: readonly ChipOption[];
  value: string | null;
  onChange: (id: string) => void;
  locale: 'bn' | 'en';
  label: string;
  searchPlaceholder: string;
  emptyText?: string;
  testIdPrefix: string;
}

/**
 * Large tappable grid for Heads & Sub-types (AGENT_SKILLS §4).
 * Shows search automatically when `items.length > 12`. Colour is paired with check icon + border.
 */
export function ChipGrid({
  items,
  value,
  onChange,
  locale,
  label,
  searchPlaceholder,
  emptyText,
  testIdPrefix,
}: ChipGridProps) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const visible = q
    ? items.filter((it) => it.name.toLowerCase().includes(q) || (it.nameBn ?? '').toLowerCase().includes(q) || it.code.toLowerCase().includes(q))
    : items;

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium text-slate-800">{label}</span>
      {items.length > 12 && (
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            className="min-h-12 w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          />
        </div>
      )}
      {visible.length === 0 ? (
        emptyText ? <p className="text-sm text-slate-500">{emptyText}</p> : null
      ) : (
        <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
          {visible.map((item) => {
            const selected = item.id === value;
            const title = displayName({ name: item.name, nameBn: item.nameBn }, locale);
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={selected}
                data-testid={`${testIdPrefix}-${item.code}`}
                onClick={() => onChange(item.id)}
                className={cn(
                  'inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3.5 py-2 text-sm font-medium transition-colors active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
                  selected
                    ? 'border-brand bg-brand-soft font-semibold text-brand'
                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50',
                )}
              >
                {selected && <Check aria-hidden="true" className="size-4 shrink-0 text-brand" />}
                <span>{title}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

'use client';

import { ChevronDown, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { normalizeDigits } from '@/lib/money';

export interface SearchableOption {
  id: string;
  label: string;
  detail?: string | null;
  search?: readonly (string | null | undefined)[];
}

type Props = {
  label: string;
  options: readonly SearchableOption[];
  defaultValue?: string;
  value?: string;
  onChange?: (id: string) => void;
  name?: string;
  required?: boolean;
  testId?: string;
  disabled?: boolean;
};

const normalize = (text: string) => normalizeDigits(text).normalize('NFKC').toLocaleLowerCase().trim();

function matches(option: SearchableOption, query: string) {
  const fields = [option.label, option.detail, ...(option.search ?? [])].filter((value): value is string => !!value);
  const haystack = fields.map(normalize);
  const phoneQuery = query.replace(/[+\s().-]/g, '');
  if (/^\d{3,}$/.test(phoneQuery) && option.detail) {
    const phone = normalize(option.detail).replace(/[+\s().-]/g, '');
    if (/^\d+$/.test(phone) && (phone.includes(phoneQuery) || (phone.startsWith('880') && `0${phone.slice(3)}`.includes(phoneQuery)))) return true;
  }
  return query.split(/\s+/).every((term) => haystack.some((field) => field.includes(term)));
}

/** An editable combobox whose submitted value is always the chosen option's ID. */
export function SearchablePicker({ label, options, defaultValue = '', value, onChange, name, required, testId, disabled }: Props) {
  const t = useTranslations('searchablePicker');
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const [storedValue, setStoredValue] = useState(defaultValue);
  const [query, setQuery] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const selected = options.find((option) => option.id === (value ?? storedValue));
  const term = normalize(query ?? '');
  const results = term ? options.filter((option) => matches(option, term)) : options;
  const active = open ? results[highlight] : undefined;

  function close() {
    setOpen(false);
    setQuery(null);
    setHighlight(-1);
  }

  function choose(option: SearchableOption) {
    setStoredValue(option.id);
    onChange?.(option.id);
    close();
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      if (active) choose(active);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      if (!results.length) return;
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      const index = highlight < 0 ? (offset > 0 ? 0 : results.length - 1) : (highlight + offset + results.length) % results.length;
      setHighlight(index);
      list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
    }
  }

  return (
    <div className="grid min-w-0 gap-1.5">
      <label id={`${id}-label`} htmlFor={id} className="text-sm font-medium text-slate-800">{label}</label>
      {name && <input name={name} type="hidden" value={selected?.id ?? ''} />}
      <div className="relative">
        <Search aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
        <input
          id={id}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-controls={open ? `${id}-options` : undefined}
          aria-expanded={open}
          aria-required={required}
          aria-activedescendant={active ? `${id}-option-${highlight}` : undefined}
          autoComplete="off"
          data-testid={testId}
          required={required && !selected}
          disabled={disabled}
          value={query ?? selected?.label ?? ''}
          placeholder={t('placeholder')}
          onFocus={(event) => { setOpen(true); event.currentTarget.select(); }}
          onClick={() => setOpen(true)}
          onBlur={close}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
            setHighlight(0);
          }}
          onKeyDown={handleKey}
          className="min-h-12 w-full min-w-0 rounded-lg border border-slate-300 bg-white pe-10 ps-9 text-base focus-visible:outline-2 focus-visible:outline-brand"
        />
        <ChevronDown aria-hidden="true" className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
      </div>
      {open && (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <ul ref={list} id={`${id}-options`} role="listbox" aria-labelledby={`${id}-label`} className="max-h-48 overflow-y-auto overscroll-contain">
            {results.map((option, index) => (
              <li
                key={option.id}
                id={`${id}-option-${index}`}
                role="option"
                aria-selected={option.id === selected?.id}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(option)}
                className={`flex min-h-11 cursor-pointer flex-col justify-center gap-0.5 px-3 py-2 text-sm hover:bg-brand-soft ${index === highlight ? 'bg-brand-soft' : ''}`}
              >
                <span className="break-words font-medium text-slate-900">{option.label}</span>
                {option.detail && <span className="break-words text-xs tabular-nums text-slate-600">{option.detail}</span>}
              </li>
            ))}
          </ul>
          {!results.length && <p role="status" className="px-3 py-2 text-sm text-slate-600">{t('empty')}</p>}
        </div>
      )}
    </div>
  );
}

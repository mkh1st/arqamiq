import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import bn from './messages/bn.json';
import en from './messages/en.json';
import { diffMessages, flattenMessages } from './keys';

describe('flattenMessages', () => {
  it('flattens nested namespaces to dotted keys', () => {
    expect(flattenMessages({ a: { b: 'x', c: { d: 'y' } }, e: 'z' })).toEqual({ 'a.b': 'x', 'a.c.d': 'y', e: 'z' });
  });
});

describe('diffMessages', () => {
  const base = { entry: { fund: 'Fund', thanks: 'Thanks {name}' }, ok: 'ok' };
  it('is clean for identical shapes', () => {
    expect(diffMessages(base, { entry: { fund: 'তহবিল', thanks: 'ধন্যবাদ {name}' }, ok: 'ঠিক' })).toEqual({
      missing: [], extra: [], placeholderMismatch: [], empty: [],
    });
  });
  it('reports a key missing from the other locale, and an extra one', () => {
    const d = diffMessages(base, { entry: { fund: 'তহবিল' }, ok: 'ঠিক', stray: 'x' });
    expect(d.missing).toEqual(['entry.thanks']);
    expect(d.extra).toEqual(['stray']);
  });
  it('reports ICU placeholders that differ (a translation that drops {name})', () => {
    expect(diffMessages(base, { entry: { fund: 'f', thanks: 'ধন্যবাদ' }, ok: 'ঠিক' }).placeholderMismatch).toEqual(['entry.thanks']);
    expect(diffMessages(base, { entry: { fund: 'f', thanks: 'ধন্যবাদ {nam}' }, ok: 'ঠিক' }).placeholderMismatch).toEqual(['entry.thanks']);
  });
  it('treats ICU plural arguments as placeholders too', () => {
    const a = { n: '{count, plural, one {# item} other {# items}}' };
    expect(diffMessages(a, { n: '{count, plural, one {# টি} other {# টি}}' }).placeholderMismatch).toEqual([]);
    expect(diffMessages(a, { n: '{total, plural, one {# টি} other {# টি}}' }).placeholderMismatch).toEqual(['n']);
  });
  it('reports empty or whitespace-only translations', () => {
    expect(diffMessages(base, { entry: { fund: '', thanks: '  {name}' }, ok: ' \n' }).empty).toEqual(['entry.fund', 'ok']);
  });
});

describe('the real message files', () => {
  it('bn and en have exactly the same keys and placeholders, none empty', () => {
    expect(diffMessages(en, bn)).toEqual({ missing: [], extra: [], placeholderMismatch: [], empty: [] });
    expect(diffMessages(bn, en)).toEqual({ missing: [], extra: [], placeholderMismatch: [], empty: [] });
  });
  it('contains the accounting glossary (AGENT_SKILLS section 2) in both languages', () => {
    const g = flattenMessages(bn as never);
    const e = flattenMessages(en as never);
    const expected: [string, string, string][] = [
      ['glossary.fund', 'তহবিল', 'Fund'],
      ['glossary.generalFund', 'সাধারণ তহবিল', 'General Fund'],
      ['glossary.miskinFund', 'মিসকিন তহবিল', 'Miskin Fund'],
      ['glossary.fatihaFund', 'ফাতিহা তহবিল', 'Fatiha Fund'],
      ['glossary.incomeHead', 'আয় খাত', 'Income head'],
      ['glossary.expenseHead', 'ব্যয় খাত', 'Expense head'],
      ['glossary.subtype', 'উপখাত', 'Sub-type'],
      ['glossary.donation', 'দান', 'Donation'],
      ['glossary.pledge', 'প্রতিশ্রুতি', 'Pledge'],
      ['glossary.goods', 'পণ্য', 'Goods'],
      ['glossary.transfer', 'তহবিল স্থানান্তর', 'Transfer'],
      ['glossary.receipt', 'রসিদ', 'Receipt'],
      ['glossary.balance', 'জমা / ব্যালেন্স', 'Balance'],
      ['glossary.paid', 'পরিশোধিত', 'Paid'],
      ['glossary.partial', 'আংশিক', 'Partial'],
      ['glossary.unpaid', 'বকেয়া', 'Unpaid'],
      ['glossary.void', 'বাতিল', 'Void'],
      ['glossary.collector', 'আদায়কারী', 'Collector'],
      ['glossary.cashier', 'ক্যাশিয়ার', 'Cashier'],
    ];
    for (const [key, b, n] of expected) {
      expect(g[key], key).toBe(b);
      expect(e[key], key).toBe(n);
    }
  });
});

describe('scripts/i18n-check.ts', () => {
  const run = (dir?: string) =>
    spawnSync('npx', ['tsx', 'scripts/i18n-check.ts', ...(dir ? [dir] : [])], { shell: true, encoding: 'utf8' });

  it('exits 0 on the real messages', () => {
    const r = run();
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });

  it('exits non-zero and names the key when a translation is missing', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'i18n-'));
    try {
      writeFileSync(path.join(dir, 'en.json'), JSON.stringify({ a: { b: 'x', c: 'y' } }));
      writeFileSync(path.join(dir, 'bn.json'), JSON.stringify({ a: { b: 'ক' } }));
      const r = run(dir);
      expect(r.status).not.toBe(0);
      expect(r.stdout + r.stderr).toContain('a.c');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}, 60_000);

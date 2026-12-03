import { describe, expect, it } from 'vitest';
import { amountInWords } from './bn-words';
import { MAX_POISHA } from './money';

describe('amountInWords: Bangla', () => {
  const cases: [number, string][] = [
    [12500000, 'এক লক্ষ পঁচিশ হাজার টাকা মাত্র'], // spec example (৳1,25,000)
    [120000, 'এক হাজার দুইশত টাকা মাত্র'], // CONTEXT §9 example (৳1,200)
    [0, 'শূন্য টাকা মাত্র'],
    [100, 'এক টাকা মাত্র'],
    [1900, 'উনিশ টাকা মাত্র'],
    [8800, 'আটাশি টাকা মাত্র'],
    [1000, 'দশ টাকা মাত্র'],
    [10000, 'একশত টাকা মাত্র'],
    [100000, 'এক হাজার টাকা মাত্র'],
    [10000000, 'এক লক্ষ টাকা মাত্র'],
    [1000000000, 'এক কোটি টাকা মাত্র'],
    [12345678900, 'বারো কোটি চৌত্রিশ লক্ষ ছাপ্পান্ন হাজার সাতশত ঊননব্বই টাকা মাত্র'],
    [100000000000, 'একশত কোটি টাকা মাত্র'], // crore part can itself be >= 100
    [5, 'পাঁচ পয়সা মাত্র'], // paisa only
    [125050, 'এক হাজার দুইশত পঞ্চাশ টাকা ও পঞ্চাশ পয়সা মাত্র'],
    [101, 'এক টাকা ও এক পয়সা মাত্র'],
  ];
  it.each(cases)('%i -> %s', (poisha, words) => {
    expect(amountInWords(poisha, 'bn')).toBe(words);
  });

  it('has a distinct word for every number 1..99 (no copy/paste gaps)', () => {
    const seen = new Map<string, number>();
    for (let n = 1; n <= 99; n++) {
      const w = amountInWords(n * 100, 'bn').replace(' টাকা মাত্র', '');
      expect(w, `n=${n}`).not.toMatch(/undefined|NaN/);
      expect(seen.has(w), `${n} duplicates ${seen.get(w)}: ${w}`).toBe(false);
      seen.set(w, n);
    }
  });
});

describe('amountInWords: English (lakh/crore system)', () => {
  const cases: [number, string][] = [
    [12500000, 'One Lakh Twenty-Five Thousand Taka Only'], // spec example
    [0, 'Zero Taka Only'],
    [100, 'One Taka Only'],
    [1900, 'Nineteen Taka Only'],
    [2000, 'Twenty Taka Only'],
    [2100, 'Twenty-One Taka Only'],
    [10000, 'One Hundred Taka Only'],
    [120000, 'One Thousand Two Hundred Taka Only'],
    [10000000, 'One Lakh Taka Only'],
    [1000000000, 'One Crore Taka Only'],
    [100000000000, 'One Hundred Crore Taka Only'],
    [12345678900, 'Twelve Crore Thirty-Four Lakh Fifty-Six Thousand Seven Hundred Eighty-Nine Taka Only'],
    [5, 'Five Paisa Only'],
    [125050, 'One Thousand Two Hundred Fifty Taka and Fifty Paisa Only'],
  ];
  it.each(cases)('%i -> %s', (poisha, words) => {
    expect(amountInWords(poisha, 'en')).toBe(words);
  });
});

describe('amountInWords: limits', () => {
  it('handles the largest safe amount without throwing', () => {
    expect(amountInWords(MAX_POISHA, 'en')).toMatch(/Crore.*Taka and Ninety-One Paisa Only$/);
    expect(amountInWords(MAX_POISHA, 'bn')).toMatch(/কোটি.*টাকা ও একানব্বই পয়সা মাত্র$/);
  });
  it('rejects negatives, fractions and unsafe numbers', () => {
    for (const bad of [-1, 1.5, Number.NaN, MAX_POISHA + 2]) {
      expect(() => amountInWords(bad, 'en')).toThrow(RangeError);
    }
  });
});

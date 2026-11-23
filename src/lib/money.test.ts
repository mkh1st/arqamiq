import { describe, expect, it } from 'vitest';
import { formatTaka, MAX_POISHA, MoneyError, normalizeDigits, toPoisha } from './money';

describe('normalizeDigits', () => {
  it('maps Bangla digits to ASCII and leaves everything else alone', () => {
    expect(normalizeDigits('১২৩৪৫৬৭৮৯০')).toBe('1234567890');
    expect(normalizeDigits('৳১,২৫০.৫০ Tk')).toBe('৳1,250.50 Tk');
    expect(normalizeDigits('')).toBe('');
  });
});

describe('toPoisha: accepted input', () => {
  const ok: [string, number][] = [
    ['1,250.50', 125050], // acceptance example
    ['0', 0],
    ['0.05', 5],
    ['.5', 50],
    ['5.', 500],
    ['100', 10000],
    ['১২৫০.৫০', 125050], // Bangla digits
    ['১,২৫,০০০', 12500000], // Bangla digits + lakh grouping
    ['1,25,000', 12500000], // lakh grouping
    ['  ৳ 1,250.50  ', 125050], // currency symbol + spaces
    ['0.29', 29], // 0.29*100 = 28.999… with floats
    ['1.15', 115], // 1.15*100 = 114.99999999999999 with floats
    ['19.99', 1999],
    ['4.35', 435],
    ['8.2', 820],
    ['90071992547409.91', MAX_POISHA], // exactly the largest safe integer
  ];
  it.each(ok)('%j -> %i', (input, expected) => {
    expect(toPoisha(input)).toBe(expected);
  });
});

describe('toPoisha: rejected input', () => {
  const bad: [string, string][] = [
    ['', 'EMPTY'],
    ['   ', 'EMPTY'],
    ['abc', 'INVALID'],
    ['1e3', 'INVALID'],
    ['0x10', 'INVALID'],
    ['-5', 'INVALID'],
    ['+5', 'INVALID'],
    ['1.234', 'TOO_MANY_DECIMALS'], // never round money
    ['1.2.3', 'INVALID'],
    ['1,2,5.0.0', 'INVALID'],
    ['12.5,0', 'INVALID'], // comma in the fraction
    ['.', 'INVALID'],
    ['1 000', 'INVALID'], // inner space
    ['NaN', 'INVALID'],
    ['Infinity', 'INVALID'],
    ['90071992547409.92', 'TOO_LARGE'], // one poisha over MAX_SAFE_INTEGER
    ['99999999999999999999', 'TOO_LARGE'],
  ];
  it.each(bad)('%j -> %s', (input, code) => {
    expect(() => toPoisha(input)).toThrow(MoneyError);
    try {
      toPoisha(input);
    } catch (e) {
      expect((e as MoneyError).code).toBe(code);
    }
  });
});

describe('formatTaka', () => {
  it('formats Bangla with Bangla digits, lakh grouping and the symbol first', () => {
    expect(formatTaka(125050, 'bn')).toBe('৳১,২৫০.৫০'); // acceptance example
    expect(formatTaka(123456700, 'bn')).toBe('৳১২,৩৪,৫৬৭.০০');
    expect(formatTaka(5, 'bn')).toBe('৳০.০৫');
    expect(formatTaka(0, 'bn')).toBe('৳০.০০');
  });
  it('formats English with ASCII digits and lakh grouping', () => {
    expect(formatTaka(125050, 'en')).toBe('৳1,250.50');
    expect(formatTaka(123456700, 'en')).toBe('৳12,34,567.00');
    expect(formatTaka(5, 'en')).toBe('৳0.05');
  });
  it('puts the minus sign first', () => {
    expect(formatTaka(-30000, 'en')).toBe('-৳300.00');
    expect(formatTaka(-5, 'bn')).toBe('-৳০.০৫');
  });
  it('is exact at the largest safe amount (no float rounding)', () => {
    expect(formatTaka(MAX_POISHA, 'en')).toBe('৳9,00,71,99,25,47,409.91');
  });
  it('rejects non-integers and unsafe numbers', () => {
    expect(() => formatTaka(1.5, 'en')).toThrow(MoneyError);
    expect(() => formatTaka(Number.NaN, 'en')).toThrow(MoneyError);
    expect(() => formatTaka(MAX_POISHA + 2, 'en')).toThrow(MoneyError);
  });
});

describe('round trip: toPoisha(formatTaka(x)) === x', () => {
  const samples = [0, 1, 5, 99, 100, 101, 125050, 12500000, 123456700, 999999999, 10 ** 12 + 7, MAX_POISHA];
  it.each(samples)('%i in bn and en', (x) => {
    expect(toPoisha(formatTaka(x, 'bn'))).toBe(x);
    expect(toPoisha(formatTaka(x, 'en'))).toBe(x);
  });
  it('holds for 2000 pseudo-random amounts', () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let i = 0; i < 2000; i++) {
      const x = Math.floor(rnd() * 10 ** Math.floor(1 + rnd() * 14));
      expect(toPoisha(formatTaka(x, i % 2 ? 'bn' : 'en'))).toBe(x);
    }
  });
});

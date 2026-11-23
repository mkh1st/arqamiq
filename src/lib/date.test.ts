import { describe, expect, it } from 'vitest';
import { fiscalYear, isEntryDate, toEntryDate, todayDhaka } from './date';

const utc = (y: number, m: number, d: number, h = 0, min = 0) => new Date(Date.UTC(y, m - 1, d, h, min));

describe('toEntryDate (Asia/Dhaka, UTC+6)', () => {
  it('flips to the next BD day at 18:00 UTC', () => {
    expect(toEntryDate(utc(2026, 11, 20, 17, 59))).toBe('2026-11-20');
    expect(toEntryDate(utc(2026, 11, 20, 18, 0))).toBe('2026-11-21');
    expect(toEntryDate(utc(2026, 11, 20, 23, 30))).toBe('2026-11-21'); // acceptance case
  });
  it('differs from the UTC date exactly in the 18:00-24:00 UTC window', () => {
    const d = utc(2026, 5, 31, 20, 0);
    expect(d.toISOString().slice(0, 10)).toBe('2026-05-31');
    expect(toEntryDate(d)).toBe('2026-06-01');
  });
  it('rolls month and year correctly', () => {
    expect(toEntryDate(utc(2026, 12, 31, 19, 0))).toBe('2027-01-01');
    expect(toEntryDate(utc(2028, 2, 28, 18, 0))).toBe('2028-02-29'); // leap year
    expect(toEntryDate(utc(2027, 2, 28, 18, 0))).toBe('2027-03-01');
  });
  it('rejects an invalid Date', () => {
    expect(() => toEntryDate(new Date('nope'))).toThrow(RangeError);
  });
});

describe('todayDhaka', () => {
  it('uses the injected clock', () => {
    expect(todayDhaka(utc(2026, 11, 20, 23, 30))).toBe('2026-11-21');
  });
  it('returns a valid entry date for the real clock', () => {
    expect(isEntryDate(todayDhaka())).toBe(true);
  });
});

describe('isEntryDate', () => {
  it.each(['2026-11-20', '2028-02-29', '2026-01-01', '2026-12-31'])('accepts %s', (s) => expect(isEntryDate(s)).toBe(true));
  it.each(['', '2026-13-01', '2026-00-10', '2026-02-29', '2026-04-31', '2026-1-1', '20261120', '2026-11-20T00:00', ' 2026-11-20', '২০২৬-১১-২০'])(
    'rejects %j',
    (s) => expect(isEntryDate(s)).toBe(false),
  );
});

describe('fiscalYear (calendar year, Jan-Dec)', () => {
  it('is the year of the entry date', () => {
    expect(fiscalYear('2026-01-01')).toBe(2026);
    expect(fiscalYear('2026-12-31')).toBe(2026);
  });
  it('rejects a bad date', () => {
    expect(() => fiscalYear('2026-02-30')).toThrow(RangeError);
  });
});

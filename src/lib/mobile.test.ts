import { describe, expect, it } from 'vitest';
import { isSyntheticEmail, normalizeBdMobile, parseIdentifier, syntheticEmail, SYNTHETIC_EMAIL_DOMAIN } from './mobile';

describe('normalizeBdMobile: every way people type the same number gives one E.164 value', () => {
  const same = [
    '01712345678',
    '+8801712345678',
    '8801712345678',
    '008801712345678',
    '+880 1712 345678',
    '+880-1712-345-678',
    '(017) 1234-5678',
    '017 12345678',
    '০১৭১২৩৪৫৬৭৮', // Bangla digits
    '+৮৮০১৭১২৩৪৫৬৭৮',
    '  01712345678  ',
    '‎01712345678‏', // direction marks pasted from chat apps
    '+880 1712345678', // non-breaking space
  ];
  it.each(same)('%j -> +8801712345678', (input) => {
    expect(normalizeBdMobile(input)).toBe('+8801712345678');
  });

  it('accepts every Bangladeshi operator prefix 013-019', () => {
    for (const p of ['013', '014', '015', '016', '017', '018', '019']) {
      expect(normalizeBdMobile(`${p}12345678`), p).toBe(`+880${p.slice(1)}12345678`);
    }
  });

  const rejected = [
    '', ' ', 'abc', '1712345678', // missing leading 0
    '0171234567', // 10 digits
    '017123456789', // 12 digits
    '01212345678', // 012 is not a mobile prefix
    '01012345678', '01112345678',
    '+8801212345678', '+8791712345678', // wrong country
    '+14155552671', // other country
    '01712-345-678x', '017123456ab', '0171234567८', // junk in the middle
    '+880+1712345678',
    'user@example.com',
  ];
  it.each(rejected)('rejects %j', (input) => {
    expect(normalizeBdMobile(input)).toBeNull();
  });
});

describe('synthetic email (hidden address for mobile-only users)', () => {
  it('is <E.164>@phone.arqamiq.app', () => {
    expect(SYNTHETIC_EMAIL_DOMAIN).toBe('phone.arqamiq.app');
    expect(syntheticEmail('+8801712345678')).toBe('+8801712345678@phone.arqamiq.app');
  });
  it('is recognised case-insensitively, including look-alike registrations', () => {
    expect(isSyntheticEmail('+8801712345678@phone.arqamiq.app')).toBe(true);
    expect(isSyntheticEmail('anything@PHONE.ARQAMIQ.APP')).toBe(true);
    expect(isSyntheticEmail('a@phone.arqamiq.app ')).toBe(true);
    expect(isSyntheticEmail('a@sub.phone.arqamiq.app')).toBe(false); // other domain, not ours
    expect(isSyntheticEmail('a@arqamiq.app')).toBe(false);
    expect(isSyntheticEmail('a@gmail.com')).toBe(false);
  });
  it('refuses to build one from a non-E.164 value', () => {
    expect(() => syntheticEmail('01712345678')).toThrow();
    expect(() => syntheticEmail('x@y.com')).toThrow();
  });
});

describe('parseIdentifier (login / signup field: a mobile number or an email)', () => {
  it('treats text with @ as an email: trimmed and lower-cased', () => {
    expect(parseIdentifier('  Admin@Example.COM ')).toEqual({ kind: 'email', email: 'admin@example.com', mobile: null });
  });
  it('treats everything else as a mobile number and derives the hidden email', () => {
    expect(parseIdentifier('০১৭১২৩৪৫৬৭৮')).toEqual({
      kind: 'mobile', email: '+8801712345678@phone.arqamiq.app', mobile: '+8801712345678',
    });
  });
  it('returns null for an invalid mobile and for a malformed email', () => {
    expect(parseIdentifier('12345')).toBeNull();
    expect(parseIdentifier('')).toBeNull();
    expect(parseIdentifier('no-at-sign-here')).toBeNull();
    expect(parseIdentifier('a@b')).toBeNull();
    expect(parseIdentifier('a b@c.com')).toBeNull();
    expect(parseIdentifier('@c.com')).toBeNull();
  });
  it('never lets a person register or log in AS a synthetic address by typing it as an email', () => {
    expect(parseIdentifier('+8801712345678@phone.arqamiq.app')).toBeNull();
    expect(parseIdentifier('x@phone.arqamiq.app')).toBeNull();
  });
  it('is idempotent: the same person gives the same identity however it is typed', () => {
    const a = parseIdentifier('01712345678');
    const b = parseIdentifier('+৮৮০ ১৭১২-৩৪৫৬৭৮');
    expect(a).toEqual(b);
  });
});

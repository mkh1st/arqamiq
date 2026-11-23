import { describe, expect, it } from 'vitest';
import { displayName } from './display-name';

describe('displayName: bilingual master data (name + optional name_bn)', () => {
  it('bn prefers name_bn when present', () => {
    expect(displayName({ name: 'General', nameBn: 'সাধারণ তহবিল' }, 'bn')).toBe('সাধারণ তহবিল');
  });
  it('bn falls back to name when name_bn is missing, null or blank', () => {
    expect(displayName({ name: 'Zakat' }, 'bn')).toBe('Zakat');
    expect(displayName({ name: 'Zakat', nameBn: null }, 'bn')).toBe('Zakat');
    expect(displayName({ name: 'Zakat', nameBn: '' }, 'bn')).toBe('Zakat');
    expect(displayName({ name: 'Zakat', nameBn: '   \n' }, 'bn')).toBe('Zakat');
  });
  it('en always shows name (what the user typed), never name_bn', () => {
    expect(displayName({ name: 'General', nameBn: 'সাধারণ তহবিল' }, 'en')).toBe('General');
  });
  it('trims the shown value', () => {
    expect(displayName({ name: '  General ', nameBn: ' সাধারণ ' }, 'bn')).toBe('সাধারণ');
    expect(displayName({ name: '  General ' }, 'en')).toBe('General');
  });
});

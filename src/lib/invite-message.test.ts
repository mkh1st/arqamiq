import { describe, expect, it } from 'vitest';
import { formatInviteMessage, resolveApkDownloadUrl, resolveLoginUrl } from './invite-message';

describe('resolveApkDownloadUrl', () => {
  const origin = 'https://arqamiq.vercel.app';

  it('returns custom HTTPS URL such as Google Drive as-is (trimmed)', () => {
    const driveUrl = '  https://drive.google.com/file/d/abc123/view?usp=sharing  ';
    expect(resolveApkDownloadUrl(driveUrl, origin)).toBe('https://drive.google.com/file/d/abc123/view?usp=sharing');
  });

  it('falls back to /downloads/ArqamiQ.apk when custom URL is null, empty, or non-HTTPS', () => {
    const expected = 'https://arqamiq.vercel.app/downloads/ArqamiQ.apk';
    expect(resolveApkDownloadUrl(null, origin)).toBe(expected);
    expect(resolveApkDownloadUrl(undefined, origin)).toBe(expected);
    expect(resolveApkDownloadUrl('   ', origin)).toBe(expected);
    expect(resolveApkDownloadUrl('http://drive.google.com/file/d/abc/view', origin)).toBe(expected);
    expect(resolveApkDownloadUrl('javascript:alert(1)', origin)).toBe(expected);
    expect(resolveApkDownloadUrl('not-a-url', origin)).toBe(expected);
  });
});

describe('formatInviteMessage', () => {
  const values = {
    name: 'Karim {admin}',
    login: '+8801712345678',
    credential: '123456',
    apk: 'https://drive.google.com/file/d/xyz/view',
    loginUrl: 'https://arqamiq.vercel.app/bn/login',
  };

  it('resolves localized login URL on the given origin', () => {
    expect(resolveLoginUrl('bn', 'https://arqamiq.vercel.app')).toBe('https://arqamiq.vercel.app/bn/login');
    expect(resolveLoginUrl('en', 'https://arqamiq.vercel.app')).toBe('https://arqamiq.vercel.app/en/login');
  });

  it('falls back when template is null, undefined, or whitespace', () => {
    expect(formatInviteMessage({ template: null, fallback: 'DEFAULT', values })).toBe('DEFAULT');
    expect(formatInviteMessage({ template: undefined, fallback: 'DEFAULT', values })).toBe('DEFAULT');
    expect(formatInviteMessage({ template: '   \n  ', fallback: 'DEFAULT', values })).toBe('DEFAULT');
  });

  it('replaces {name}, {login}, {credential}, {apk}, {loginUrl} in a single pass without re-interpolating values', () => {
    const template = '{loginUrl}\nWelcome {name}!\nID: {login}\nPass: {credential}\nAPK: {apk}';
    expect(formatInviteMessage({ template, fallback: 'DEFAULT', values })).toBe(
      'https://arqamiq.vercel.app/bn/login\nWelcome Karim {admin}!\nID: +8801712345678\nPass: 123456\nAPK: https://drive.google.com/file/d/xyz/view',
    );
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  buildWhatsappLink,
  canShareFiles,
  containsSecretKeyword,
  normalizeWhatsappPhone,
  renderWhatsappTemplate,
  shareFileOrFallback,
  truncateWhatsappText,
  WHATSAPP_ENCODED_TEXT_MAX_LEN,
  WHATSAPP_TEMPLATES,
  WHATSAPP_TEXT_MAX_CHARS,
} from './whatsapp';

describe('whatsapp phone normalization', () => {
  it('normalizes Bangladeshi numbers (local, Bangla digits, +880, 00880, chat-pasted) to E.164 without +', () => {
    expect(normalizeWhatsappPhone('01712345678')).toBe('8801712345678');
    expect(normalizeWhatsappPhone('০১৭১২৩৪৫৬৭৮')).toBe('8801712345678');
    expect(normalizeWhatsappPhone('+880 1712-345 678')).toBe('8801712345678');
    expect(normalizeWhatsappPhone('00880\u200f1712345678')).toBe('8801712345678');
    expect(normalizeWhatsappPhone('8801911223344')).toBe('8801911223344');
  });

  it('normalizes international E.164 numbers without + and rejects invalid numbers', () => {
    expect(normalizeWhatsappPhone('+1 415-555-2671')).toBe('14155552671');
    expect(normalizeWhatsappPhone('00447911123456')).toBe('447911123456');

    expect(normalizeWhatsappPhone('')).toBeNull();
    expect(normalizeWhatsappPhone('   ')).toBeNull();
    expect(normalizeWhatsappPhone('01234567890')).toBeNull(); // invalid BD prefix 012
    expect(normalizeWhatsappPhone('8801234567890')).toBeNull();
    expect(normalizeWhatsappPhone('01712')).toBeNull();
    expect(normalizeWhatsappPhone('not-a-phone')).toBeNull();
  });
});

describe('whatsapp link builder & Bangla encoding limits', () => {
  it('builds wa.me/<number>?text=... for normalized phone and omits number when blank', () => {
    const withPhone = buildWhatsappLink({
      phone: '+8801712345678',
      text: 'রসিদ আরকামিক-২০২৬-০০০০০১ (৳৫০০.০০)',
    });
    expect(withPhone.phone).toBe('8801712345678');
    expect(withPhone.href).toMatch(/^https:\/\/wa\.me\/8801712345678\?text=/);
    expect(withPhone.href).not.toContain('+880');
    expect(decodeURIComponent(withPhone.href.split('text=')[1]!)).toBe('রসিদ আরকামিক-২০২৬-০০০০০১ (৳৫০০.০০)');

    const blankPhone = buildWhatsappLink({ phone: null, text: 'Receipt ready' });
    expect(blankPhone.phone).toBeNull();
    expect(blankPhone.href).toBe('https://wa.me/?text=Receipt%20ready');
  });

  it('enforces char limits and UTF-8 encoded length caps on long Bangla text without cutting surrogate pairs', () => {
    const longBangla = 'দান ও রসিদ বিবরণ '.repeat(60); // > 500 chars and huge percent-encoded byte length
    const clipped = truncateWhatsappText(longBangla);
    expect(clipped.truncated).toBe(true);
    expect(Array.from(clipped.text).length).toBeLessThanOrEqual(WHATSAPP_TEXT_MAX_CHARS);
    expect(encodeURIComponent(clipped.text).length).toBeLessThanOrEqual(WHATSAPP_ENCODED_TEXT_MAX_LEN);
    expect(clipped.text.endsWith('…')).toBe(true);

    // Emoji surrogate-pair safety check
    const emojiStr = '🌙'.repeat(120);
    const clippedEmoji = truncateWhatsappText(emojiStr, 25, 200);
    expect(clippedEmoji.truncated).toBe(true);
    expect(() => encodeURIComponent(clippedEmoji.text)).not.toThrow();
  });
});

describe('whatsapp message templates & secret stripping', () => {
  it('contains zero PIN/password/secret references in built-in bn/en presets', () => {
    for (const locale of ['bn', 'en'] as const) {
      for (const tpl of Object.values(WHATSAPP_TEMPLATES[locale])) {
        expect(containsSecretKeyword(tpl)).toBe(false);
        expect(tpl).not.toMatch(/\{(?:pin|password|secret|otp|token)\}/i);
      }
    }
  });

  it('renders bn/en placeholders cleanly and refuses to interpolate secret keys', () => {
    const msg = renderWhatsappTemplate(WHATSAPP_TEMPLATES.bn.receipt_donor, {
      institution: 'আল-আমিন মাদরাসা',
      donor: 'হাজী করিম',
      amount: '৳১,২০০.০০',
      receiptNo: 'AA-2026-000012',
      url: 'https://arqamiq.app/bn/receipt/abc123',
      pin: '998877',
      password: 'top-secret-password',
    });
    expect(msg).toContain('হাজী করিম');
    expect(msg).toContain('AA-2026-000012');
    expect(msg).not.toContain('998877');
    expect(msg).not.toContain('top-secret-password');

    const attacked = renderWhatsappTemplate('Hello {donor} PIN={pin} PW={password} SECRET={secret}', {
      donor: 'Tariq',
      pin: '123456',
      password: 'pw',
      secret: 'sec',
    });
    expect(attacked).toBe('Hello Tariq PIN= PW= SECRET=');
    expect(attacked).not.toContain('123456');
    expect(attacked).not.toContain('sec');
  });
});

describe('Web Share API file sharing & desktop fallback', () => {
  it('feature-detects navigator.share + navigator.canShare({ files }) cleanly', () => {
    expect(canShareFiles(undefined)).toBe(false);
    expect(canShareFiles({ share: vi.fn() })).toBe(false);
    expect(canShareFiles({ share: vi.fn(), canShare: () => false })).toBe(false);
    expect(canShareFiles({ share: vi.fn(), canShare: () => { throw new Error('boom'); } })).toBe(false);
    expect(canShareFiles({ share: vi.fn(), canShare: (d) => Boolean(d?.files?.length) })).toBe(true);
  });

  it('calls navigator.share on mobile and falls back to download on desktop or non-abort error', async () => {
    const file = new File(['%PDF-1.4'], 'AA-2026-000001.pdf', { type: 'application/pdf' });

    const dl1 = vi.fn();
    const shareOk = vi.fn().mockResolvedValue(undefined);
    const out1 = await shareFileOrFallback({
      file,
      title: 'Receipt',
      text: 'Verify receipt',
      nav: { share: shareOk, canShare: () => true },
      downloadFallback: dl1,
    });
    expect(out1).toBe('shared');
    expect(shareOk).toHaveBeenCalledTimes(1);
    expect(dl1).not.toHaveBeenCalled();

    // User cancellation must NOT trigger download fallback
    const dlAbort = vi.fn();
    const abortErr = new Error('cancelled');
    abortErr.name = 'AbortError';
    const outAbort = await shareFileOrFallback({
      file,
      nav: { share: vi.fn().mockRejectedValue(abortErr), canShare: () => true },
      downloadFallback: dlAbort,
    });
    expect(outAbort).toBe('cancelled');
    expect(dlAbort).not.toHaveBeenCalled();

    // Unsupported desktop falls back to download
    const dlDesktop = vi.fn();
    const outDesktop = await shareFileOrFallback({
      file,
      nav: {},
      downloadFallback: dlDesktop,
    });
    expect(outDesktop).toBe('fallback');
    expect(dlDesktop).toHaveBeenCalledTimes(1);
  });
});

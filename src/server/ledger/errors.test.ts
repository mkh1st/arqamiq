/**
 * Error code parity (triggers.sql ↔ LEDGER_ERROR_CODES ↔ bn/en.json), cause-chain mapping,
 * Unicode whitespace parity (ws.ts ↔ trimText), and Zod schema validation.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TenantError } from '@/db/repo';
import { WS_SQL } from '@/db/ws';
import { MAX_POISHA } from '@/lib/money';
import { AuthzError } from '@/server/auth/rbac';
import { LEDGER_ERROR_CODES, LedgerError, mapLedgerError } from './errors';
import {
  ALLOWED_ATTACHMENT_MIMES,
  parseTakaAmount,
  postEntrySchema,
  reverseEntrySchema,
  takaAmountSchema,
  trimText,
} from './schemas';

const ROOT = process.cwd();
const readJson = (p: string) => JSON.parse(readFileSync(path.join(ROOT, p), 'utf8')) as Record<string, unknown>;

describe('error code parity across triggers, errors.ts and i18n', () => {
  it('every RAISE(ABORT, LEDGER|SECURITY:...) in triggers.sql is in LEDGER_ERROR_CODES and maps cleanly', () => {
    const sqlText = readFileSync(path.join(ROOT, 'src/db/triggers.sql'), 'utf8');
    const matches = [...sqlText.matchAll(/RAISE\s*\(\s*ABORT\s*,\s*'(LEDGER|SECURITY):([A-Z0-9_]+)'\s*\)/g)];
    expect(matches.length).toBeGreaterThanOrEqual(35);

    const known = new Set<string>(LEDGER_ERROR_CODES);
    for (const [, prefix, code] of matches) {
      expect(known.has(code!), `Missing trigger code ${prefix}:${code} in LEDGER_ERROR_CODES`).toBe(true);
      const wrapped = new Error('Failed query: UPDATE journal_entries ...', {
        cause: new Error(`SQLITE_ABORT: ${prefix}:${code}`),
      });
      expect(mapLedgerError(wrapped)).toEqual({ ok: false, code });
    }
  });

  it('every code in LEDGER_ERROR_CODES has a non-empty message under errors.ledger.<CODE> in both bn.json and en.json', () => {
    const bn = readJson('src/i18n/messages/bn.json');
    const en = readJson('src/i18n/messages/en.json');
    const bnLedger = ((bn.errors as Record<string, unknown> | undefined)?.ledger ?? {}) as Record<string, unknown>;
    const enLedger = ((en.errors as Record<string, unknown> | undefined)?.ledger ?? {}) as Record<string, unknown>;

    for (const code of LEDGER_ERROR_CODES) {
      expect(typeof bnLedger[code], `bn.json missing errors.ledger.${code}`).toBe('string');
      expect(String(bnLedger[code]).trim().length, `bn.json blank errors.ledger.${code}`).toBeGreaterThan(0);
      expect(typeof enLedger[code], `en.json missing errors.ledger.${code}`).toBe('string');
      expect(String(enLedger[code]).trim().length, `en.json blank errors.ledger.${code}`).toBeGreaterThan(0);
    }
  });
});

describe('mapLedgerError()', () => {
  it('maps LedgerError, AuthzError and TenantError', () => {
    expect(mapLedgerError(new LedgerError('VOUCHER_REQUIRED'))).toEqual({ ok: false, code: 'VOUCHER_REQUIRED' });
    expect(mapLedgerError(new LedgerError('INVALID_INPUT', { amount: ['invalid'] }))).toEqual({
      ok: false,
      code: 'INVALID_INPUT',
      fieldErrors: { amount: ['invalid'] },
    });

    expect(mapLedgerError(new AuthzError('FORBIDDEN'))).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(mapLedgerError(new AuthzError('READ_ONLY'))).toEqual({ ok: false, code: 'READ_ONLY' });
    expect(mapLedgerError(new AuthzError('TENANT_SUSPENDED'))).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });

    expect(mapLedgerError(new TenantError('NOT_FOUND'))).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(mapLedgerError(new TenantError('TENANT_SUSPENDED'))).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });
    expect(mapLedgerError(new TenantError('LEDGER_ONLY'))).toEqual({ ok: false, code: 'FORBIDDEN' });
  });

  it('walks nested cause chains safely (including circular causes)', () => {
    const root = new Error('SQLITE_CONSTRAINT_TRIGGER: LEDGER:NEGATIVE_BALANCE');
    const mid = new Error('libsql wrapper', { cause: root });
    const top = new Error('Failed query: ...', { cause: mid });
    expect(mapLedgerError(top)).toEqual({ ok: false, code: 'NEGATIVE_BALANCE' });

    const cyc1: { message: string; cause?: unknown } = { message: 'outer' };
    const cyc2: { message: string; cause?: unknown } = { message: 'inner', cause: cyc1 };
    cyc1.cause = cyc2;
    expect(mapLedgerError(cyc1)).toEqual({ ok: false, code: 'SERVER_ERROR' });
  });

  it('maps SQLite constraint names without leaking raw database text', () => {
    expect(
      mapLedgerError(new Error('SQLITE_CONSTRAINT_UNIQUE: UNIQUE constraint failed: journal_entries.tenant_id, journal_entries.idempotency_key (je_idem_uq)')),
    ).toEqual({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });
    expect(
      mapLedgerError(new Error('SQLITE_CONSTRAINT_UNIQUE: UNIQUE constraint failed: journal_entries.reverses_entry_id')),
    ).toEqual({ ok: false, code: 'ALREADY_REVERSED' });
    expect(mapLedgerError(new Error('SQLITE_CONSTRAINT_CHECK: att_size_ck'))).toEqual({
      ok: false,
      code: 'INVALID_ATTACHMENT',
    });
    expect(
      mapLedgerError(
        new Error(
          'SQLITE_CONSTRAINT_UNIQUE: UNIQUE constraint failed: journal_entries.tenant_id, journal_entries.receipt_book_id, journal_entries.slip_number (je_receipt_book_page_uq)',
        ),
      ),
    ).toEqual({ ok: false, code: 'RECEIPT_PAGE_ALREADY_USED' });

    expect(mapLedgerError(new Error('Failed query: SELECT * FROM secret_table'))).toEqual({
      ok: false,
      code: 'SERVER_ERROR',
    });
    expect(mapLedgerError(new Error('LEDGER:UNKNOWN_XYZ'))).toEqual({
      ok: false,
      code: 'SERVER_ERROR',
    });
  });
});

describe('Unicode whitespace parity and schemas', () => {
  it('trimText strips every whitespace code point listed in src/db/ws.ts (WS_SQL)', () => {
    const codes = [32, ...[...WS_SQL.matchAll(/char\((\d+)\)/g)].map((m) => Number(m[1]))];
    expect(codes.length).toBeGreaterThan(20);
    for (const cp of codes) {
      const ch = String.fromCodePoint(cp);
      expect(trimText(`${ch}${ch}`), `code point ${cp} not stripped`).toBe('');
      expect(trimText(`${ch}দান${ch}`), `code point ${cp} around text`).toBe('দান');
    }
    expect(trimText('  সাদাকাহ  ')).toBe('সাদাকাহ');
  });

  const validIncome = {
    type: 'income' as const,
    fundId: 'f-gf',
    headId: 'h-don',
    paymentMethodId: 'pm-cash',
    amount: 50_000,
    entryDate: '2026-11-24',
    idempotencyKey: '01JB123456789ABCDEFGHJKMNP',
  };

  it('accepts valid income/expense inputs, pi:<ulid> idempotency keys, and normalizes blank optional strings to null', () => {
    const parsed = postEntrySchema.safeParse({
      ...validIncome,
      idempotencyKey: 'pi:01JB123456789ABCDEFGHJKMNP',
      subtypeId: '  ',
      donorId: '',
      payerName: '\u00A0\u200B',
      memo: '  দান \u200B ',
      attachments: [
        {
          r2Key: 't1/2026/11/01JB123456789ABCDEFGHJKMNP.webp',
          mime: ALLOWED_ATTACHMENT_MIMES[0],
          sizeBytes: 42_000,
          width: 800,
          height: 600,
        },
      ],
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success || parsed.data.type !== 'income') return;
    expect(parsed.data.subtypeId).toBeNull();
    expect(parsed.data.donorId).toBeNull();
    expect(parsed.data.payerName).toBeNull();
    expect(parsed.data.memo).toBe('দান');
  });

  it('rejects invalid amounts, dates, idempotency keys and attachments', () => {
    expect(postEntrySchema.safeParse({ ...validIncome, amount: 0 }).success).toBe(false);
    expect(postEntrySchema.safeParse({ ...validIncome, amount: -100 }).success).toBe(false);
    expect(postEntrySchema.safeParse({ ...validIncome, amount: 100.5 }).success).toBe(false);
    expect(postEntrySchema.safeParse({ ...validIncome, amount: Number.NaN }).success).toBe(false);
    expect(postEntrySchema.safeParse({ ...validIncome, amount: MAX_POISHA + 1 }).success).toBe(false);
    expect(postEntrySchema.safeParse({ ...validIncome, amount: '500' }).success).toBe(false);

    expect(postEntrySchema.safeParse({ ...validIncome, entryDate: '2026-02-30' }).success).toBe(false);
    expect(postEntrySchema.safeParse({ ...validIncome, idempotencyKey: 'short' }).success).toBe(false);
    expect(postEntrySchema.safeParse({ ...validIncome, idempotencyKey: 'has spaces here' }).success).toBe(false);

    expect(
      postEntrySchema.safeParse({
        ...validIncome,
        attachments: [{ r2Key: 't1/a.html', mime: 'text/html', sizeBytes: 100 }],
      }).success,
    ).toBe(false);
    expect(
      postEntrySchema.safeParse({
        ...validIncome,
        attachments: [{ r2Key: 't1/a.webp', mime: 'image/webp', sizeBytes: 512_001 }],
      }).success,
    ).toBe(false);
    expect(
      postEntrySchema.safeParse({
        ...validIncome,
        attachments: Array.from({ length: 6 }, (_, i) => ({
          r2Key: `t1/2026/11/a${i}.webp`,
          mime: 'image/webp',
          sizeBytes: 1000,
        })),
      }).success,
    ).toBe(false);
  });

  it('parses Bangla and English Taka strings cleanly with parseTakaAmount / takaAmountSchema', () => {
    expect(parseTakaAmount('৳১,২৫০.৫০')).toBe(125_050);
    expect(parseTakaAmount('1,25,000')).toBe(12_500_000);
    expect(takaAmountSchema.safeParse('৫০০').success).toBe(true);
    expect(takaAmountSchema.safeParse('0').success).toBe(false);
    expect(takaAmountSchema.safeParse('12.345').success).toBe(false);
    expect(takaAmountSchema.safeParse('').success).toBe(false);
  });

  it('validates reverseEntrySchema and trims Unicode whitespace from reason', () => {
    const ok = reverseEntrySchema.safeParse({
      entryId: '  01JB123456789ABCDEFGHJKMNP  ',
      reason: '\u00A0 ভুল এন্ট্রি \u200B',
      idempotencyKey: '01JB123456789ABCDEFGHJKMNP',
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.entryId).toBe('01JB123456789ABCDEFGHJKMNP');
      expect(ok.data.reason).toBe('ভুল এন্ট্রি');
    }
    expect(reverseEntrySchema.safeParse({ entryId: 'e1', reason: '\u00A0\u200B\n', idempotencyKey: '01JB123456789ABCDEFGHJKMNP' }).success).toBe(false);
    expect(reverseEntrySchema.safeParse({ entryId: 'e1', reason: 'x'.repeat(501), idempotencyKey: '01JB123456789ABCDEFGHJKMNP' }).success).toBe(false);
  });
});

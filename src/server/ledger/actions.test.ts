/**
 * Unit tests for Server Action wrappers (`postEntryAction`, `reverseEntryAction`):
 * Next.js redirect/notFound propagation from getCtx, role/writable guards, header extraction,
 * layout revalidation on non-replay writes, and error redaction.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ctx } from '@/db/repo';
import { AuthzError } from '@/server/auth/rbac';

const mockGetCtx = vi.fn();
const mockGetAuth = vi.fn();
const mockHeaders = vi.fn();
const mockGetLocale = vi.fn();
const mockRevalidatePath = vi.fn();
const mockPostEntry = vi.fn();
const mockReverseEntry = vi.fn();

vi.mock('@/server/auth/ctx', () => ({ getCtx: (...args: unknown[]) => mockGetCtx(...args) }));
vi.mock('@/server/auth/auth', () => ({ getAuth: (...args: unknown[]) => mockGetAuth(...args) }));
vi.mock('next/headers', () => ({ headers: (...args: unknown[]) => mockHeaders(...args) }));
vi.mock('next-intl/server', () => ({ getLocale: (...args: unknown[]) => mockGetLocale(...args) }));
vi.mock('next/cache', () => ({ revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args) }));
vi.mock('./post', () => ({ postEntry: (...args: unknown[]) => mockPostEntry(...args) }));
vi.mock('./reverse', () => ({ reverseEntry: (...args: unknown[]) => mockReverseEntry(...args) }));

import { ALL_MODULES_ENABLED } from '@/server/tenants/presets';
import { postEntryAction, reverseEntryAction } from './actions';

function makeCtx(role: 'inst_admin' | 'cashier' | 'collector', writable = true): Ctx {
  const user = { id: 'u-1', name: 'Tester', mobile: null, email: 't@x.com', locale: 'bn' as const };
  return Object.freeze({
    user,
    actor: user,
    tenant: Object.freeze({
      id: 'ten-1',
      slug: 'my-madrasa',
      name: 'My Madrasa',
      nameBn: null,
      type: 'madrasah' as const,
      status: writable ? ('active' as const) : ('suspended' as const),
      receiptPrefix: 'MM',
      defaultLocale: 'bn' as const,
      modules: ALL_MODULES_ENABLED,
    }),
    membership: Object.freeze({ id: 'mem-1', role, status: 'active' as const }),
    role,
    impersonation: null,
    writable,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetAuth.mockReturnValue({ db: {}, client: {} });
  mockGetLocale.mockResolvedValue('bn');
  mockHeaders.mockResolvedValue(new Headers({ 'x-forwarded-for': '203.0.113.10, 10.0.0.1', 'user-agent': 'test-browser' }));
});

describe('postEntryAction', () => {
  it('propagates redirect / notFound thrown by getCtx without catching them', async () => {
    const nextRedirect = Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT;replace;/bn/login;307;' });
    mockGetCtx.mockRejectedValueOnce(nextRedirect);
    await expect(postEntryAction('unknown', {})).rejects.toBe(nextRedirect);
    expect(mockPostEntry).not.toHaveBeenCalled();
  });

  it('refuses read-only / suspended contexts before calling postEntry', async () => {
    mockGetCtx.mockResolvedValueOnce(makeCtx('inst_admin', false));
    expect(await postEntryAction('my-madrasa', {})).toEqual({ ok: false, code: 'TENANT_SUSPENDED' });
    expect(mockPostEntry).not.toHaveBeenCalled();
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it('extracts first forwarded IP + UA, forwards to postEntry, and revalidates only when !replay', async () => {
    const ctx = makeCtx('collector', true);
    mockGetCtx.mockResolvedValue(ctx);
    mockPostEntry.mockResolvedValueOnce({ ok: true, data: { entry: { id: 'e1' }, receipt: { id: 'r1' }, replay: false } });

    const res = await postEntryAction('my-madrasa', { amount: 100 });
    expect(res.ok).toBe(true);
    expect(mockPostEntry).toHaveBeenCalledWith(ctx, { db: {}, client: {} }, { amount: 100 }, { ipAddress: '203.0.113.10', userAgent: 'test-browser' });
    expect(mockRevalidatePath).toHaveBeenCalledWith('/bn/t/my-madrasa', 'layout');

    // Replay does NOT revalidate again
    vi.clearAllMocks();
    mockGetCtx.mockResolvedValue(ctx);
    mockGetAuth.mockReturnValue({ db: {}, client: {} });
    mockHeaders.mockResolvedValue(new Headers({ 'x-real-ip': '198.51.100.5' }));
    mockPostEntry.mockResolvedValueOnce({ ok: true, data: { entry: { id: 'e1' }, receipt: { id: 'r1' }, replay: true } });

    await postEntryAction('my-madrasa', { amount: 100 });
    expect(mockPostEntry).toHaveBeenCalledWith(ctx, { db: {}, client: {} }, { amount: 100 }, { ipAddress: '198.51.100.5', userAgent: null });
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it('maps unexpected errors to SERVER_ERROR without leaking raw messages', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockGetCtx.mockResolvedValueOnce(makeCtx('inst_admin', true));
    mockGetAuth.mockImplementationOnce(() => {
      throw new Error('secret-db-connection-string');
    });

    expect(await postEntryAction('my-madrasa', {})).toEqual({ ok: false, code: 'SERVER_ERROR' });
    expect(errSpy).toHaveBeenCalledWith(expect.objectContaining({ action: 'entry.post.action', tenantId: 'ten-1' }));
    errSpy.mockRestore();
  });
});

describe('reverseEntryAction', () => {
  it('propagates getCtx errors and denies collectors before calling reverseEntry', async () => {
    const notFoundErr = new Error('NEXT_NOT_FOUND');
    mockGetCtx.mockRejectedValueOnce(notFoundErr);
    await expect(reverseEntryAction('bad-slug', {})).rejects.toBe(notFoundErr);

    mockGetCtx.mockResolvedValueOnce(makeCtx('collector', true));
    expect(await reverseEntryAction('my-madrasa', {})).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(mockReverseEntry).not.toHaveBeenCalled();
  });

  it('forwards cashier/admin reversal to reverseEntry and revalidates layout on !replay', async () => {
    const ctx = makeCtx('cashier', true);
    mockGetCtx.mockResolvedValueOnce(ctx);
    mockReverseEntry.mockResolvedValueOnce({ ok: true, data: { entry: { id: 'rev1' }, voidedReceipt: null, replay: false } });

    const res = await reverseEntryAction('my-madrasa', { entryId: 'e1', reason: 'typo', idempotencyKey: 'k-12345678' });
    expect(res.ok).toBe(true);
    expect(mockReverseEntry).toHaveBeenCalledWith(
      ctx,
      { db: {}, client: {} },
      { entryId: 'e1', reason: 'typo', idempotencyKey: 'k-12345678' },
      { ipAddress: '203.0.113.10', userAgent: 'test-browser' },
    );
    expect(mockRevalidatePath).toHaveBeenCalledWith('/bn/t/my-madrasa', 'layout');
  });

  it('maps AuthzError READ_ONLY when impersonating in read mode', async () => {
    const ctx = Object.freeze({
      ...makeCtx('inst_admin', true),
      writable: false,
    });
    mockGetCtx.mockResolvedValueOnce(ctx);
    expect(await reverseEntryAction('my-madrasa', {})).toEqual({ ok: false, code: 'READ_ONLY' });
    expect(mockReverseEntry).not.toHaveBeenCalled();
    expect(new AuthzError('READ_ONLY').code).toBe('READ_ONLY');
  });
});

import { randomBytes } from 'node:crypto';
import { and, eq, type InferSelectModel } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps, type TenantWriter } from '@/db/repo';
import { fiscalYear, todayDhaka } from '@/lib/date';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, effectiveRule, requireCan, requireHasCapability } from '@/server/auth/rbac';
import { readR2Env, verifyVoucherUpload } from '@/server/uploads/r2';
import { LedgerError, mapLedgerError, type ActionResult } from './errors';
import { resolveReceiptBookPageTx, sameReceiptBookPageForReplay } from './receipt-book-page';
import { postEntrySchema, type AttachmentInput, type PostEntryInput } from './schemas';

export const DEFAULT_VOUCHER_REQUIRED_ABOVE = 100_000; // ৳1,000 in poisha (LEDGER_RULES §5.2)
export const DEFAULT_BACKDATE_DAYS = 7; // LEDGER_RULES §7

const MS_PER_DAY = 86_400_000;
const SAFE_R2_KEY = /^[A-Za-z0-9_-]+\/[A-Za-z0-9/_-]+\.[a-z0-9]{2,5}$/;

export type JournalEntryRow = InferSelectModel<typeof tables.journalEntries>;
export type ReceiptRow = InferSelectModel<typeof tables.receipts>;

export interface PostEntryResultData {
  entry: JournalEntryRow;
  receipt: ReceiptRow | null;
  replay: boolean;
}

export interface PostEntryOpts {
  /** Injectable clock for deterministic Dhaka date / RBAC tests. */
  now?: Date;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface PostEntryTxOpts extends PostEntryOpts {
  /** Set only after verifying every expense attachment outside the write transaction. */
  vouchersVerified?: boolean;
  /** Internal service flag (e.g. GATEWAY_FEE settlement expense); never exposed via `postEntry()`. */
  allowSystemHead?: boolean;
}

export type LedgerDeps = TenantDbDeps;

export function accountKey(
  fundId: string,
  type:
    | 'asset_cash'
    | 'asset_bank'
    | 'asset_mobile'
    | 'asset_inventory'
    | 'asset_receivable'
    | 'liability_loan'
    | 'equity_interfund'
    | 'equity_opening'
    | 'income'
    | 'expense',
  headId: string | null,
  paymentMethodId: string | null,
  partyId: string | null = null,
): string {
  return `${fundId}:${type}:${headId ?? paymentMethodId ?? partyId ?? '-'}`;
}

export function liquidAccountType(pmType: 'cash' | 'bank' | 'bkash' | 'nagad' | 'bangla_qr'): 'asset_cash' | 'asset_bank' | 'asset_mobile' {
  if (pmType === 'cash') return 'asset_cash';
  if (pmType === 'bank') return 'asset_bank';
  return 'asset_mobile';
}

export function formatReceiptNo(prefix: string, seq: number): string {
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

export function isValidTenantR2Key(tenantId: string, r2Key: string): boolean {
  if (!r2Key.startsWith(`${tenantId}/`)) return false;
  if (r2Key.includes('..') || r2Key.includes('//') || r2Key.includes('\\')) return false;
  return SAFE_R2_KEY.test(r2Key);
}

function parseUtcDayMs(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

function readIntSetting(settings: Readonly<Record<string, unknown>>, key: string, fallback: number): number {
  const v = settings[key];
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : fallback;
}

export function attachmentFingerprint(atts: readonly { r2Key: string; mime: string; sizeBytes: number }[]): string[] {
  return atts.map((a) => `${a.r2Key}|${a.mime}|${a.sizeBytes}`).sort();
}

function sameEntryPayload(
  existing: JournalEntryRow,
  existingAtts: readonly { r2Key: string; mime: string; sizeBytes: number }[],
  input: PostEntryInput,
): boolean {
  if (existing.type !== input.type) return false;
  if (input.entryDate !== undefined && existing.entryDate !== input.entryDate) return false;
  if (existing.fundId !== input.fundId || existing.headId !== input.headId) return false;
  if (existing.subtypeId !== (input.subtypeId ?? null)) return false;
  if (existing.paymentMethodId !== input.paymentMethodId) return false;
  if (existing.amount !== input.amount || existing.isInKind !== false) return false;
  if (existing.memo !== (input.memo ?? null)) return false;

  const expectedDonor = input.type === 'income' ? (input.donorId ?? null) : null;
  const expectedPayer = input.type === 'income' ? (input.payerName ?? null) : null;
  if (existing.donorId !== expectedDonor || existing.payerName !== expectedPayer) return false;

  const left = attachmentFingerprint(existingAtts);
  const right = attachmentFingerprint(input.attachments);
  return left.length === right.length && left.every((val, i) => val === right[i]);
}

function buildLineSpec(
  input: PostEntryInput,
  liquidAcc: { id: string; fundId: string; headId: string | null },
  headAcc: { id: string; fundId: string; headId: string | null },
) {
  const drAcc = input.type === 'income' ? liquidAcc : headAcc;
  const crAcc = input.type === 'income' ? headAcc : liquidAcc;
  return [
    { lineNo: 1, accountId: drAcc.id, fundId: drAcc.fundId, headId: drAcc.headId, debit: input.amount, credit: 0, memo: null },
    { lineNo: 2, accountId: crAcc.id, fundId: crAcc.fundId, headId: crAcc.headId, debit: 0, credit: input.amount, memo: null },
  ];
}

export async function verifyEntryUploads(
  db: ReturnType<typeof createTenantDb>,
  ctx: Ctx,
  input: { idempotencyKey: string; attachments: readonly AttachmentInput[] },
): Promise<boolean> {
  if (input.attachments.length === 0) return false;
  validateAttachments(ctx.tenant.id, input.attachments);
  const [existing] = await db.select(tables.journalEntries, eq(tables.journalEntries.idempotencyKey, input.idempotencyKey));
  if (existing) return false;
  if (input.attachments.length > 1) {
    throw new LedgerError('INVALID_ATTACHMENT');
  }
  const cfg = readR2Env(process.env);
  const checks = await Promise.all(input.attachments.map((attachment) =>
    verifyVoucherUpload(cfg, attachment, ctx.user.id, ctx.actor.id, input.idempotencyKey),
  ));
  if (!checks.every(Boolean)) throw new LedgerError('INVALID_ATTACHMENT');
  return true;
}

export async function insertEntryAttachments(
  w: TenantWriter, ctx: Ctx, entryId: string, attachments: readonly AttachmentInput[], now: Date,
): Promise<void> {
  for (const att of attachments) {
    await w.insert(tables.attachments, {
      id: ulid(),
      entityType: 'journal_entry',
      entityId: entryId,
      r2Key: att.r2Key,
      mime: att.mime,
      sizeBytes: att.sizeBytes,
      width: att.width ?? null,
      height: att.height ?? null,
      uploadedBy: ctx.actor.id,
      createdAt: now,
    });
  }
}

export function validateAttachments(tenantId: string, attachments: readonly AttachmentInput[]): void {
  for (const att of attachments) {
    if (!isValidTenantR2Key(tenantId, att.r2Key)) {
      throw new LedgerError('INVALID_ATTACHMENT');
    }
  }
}

/**
 * Shared internal 9-step income/expense posting helper that runs inside an existing `TenantWriter`
 * (`ledgerWriter: true`) transaction so composite ledger flows (such as `recordPledgePayment`) never open nested `withWrite` calls.
 */
export async function postEntryTx(
  w: TenantWriter,
  ctx: Ctx,
  input: PostEntryInput,
  opts: PostEntryTxOpts = {},
): Promise<PostEntryResultData> {
  const now = opts.now ?? new Date();
  validateAttachments(ctx.tenant.id, input.attachments);

  const tenantMeta = await w.tenantMeta();
  if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

  const today = todayDhaka(now);
  const entryDate = input.entryDate ?? today;
  const fy = fiscalYear(entryDate);

  // Authorise before idempotency lookup so an unauthorised collector cannot probe another user's key
  if (input.type === 'income') {
    const incomeRule = effectiveRule(ctx, 'entry.income');
    const assignedHeadIds =
      incomeRule === 'assignedHeadToday' || incomeRule === 'assignedHead'
        ? (await w.select(tables.memberHeadScopes, eq(tables.memberHeadScopes.membershipId, ctx.membership.id))).map((s) => s.headId)
        : undefined;
    requireCan(ctx, 'entry.income', { headId: input.headId, assignedHeadIds, entryDate }, now);
  } else {
    requireCan(ctx, 'entry.expense', { headId: input.headId, entryDate }, now);
  }

  // Step 1: Idempotency lookup (scoped to tenant via w.select, private to creator)
  const [existing] = await w.select(tables.journalEntries, eq(tables.journalEntries.idempotencyKey, input.idempotencyKey));
  if (existing) {
    if (existing.createdBy !== ctx.user.id || existing.actorUserId !== ctx.actor.id || existing.status !== 'posted') {
      throw new LedgerError('IDEMPOTENCY_CONFLICT');
    }
    const existingAtts = await w.select(
      tables.attachments,
      and(eq(tables.attachments.entityType, 'journal_entry'), eq(tables.attachments.entityId, existing.id)),
    );
    const slipMatches =
      input.type === 'income'
        ? await sameReceiptBookPageForReplay(w, ctx, existing, input.slipNumber)
        : existing.slipNumber === null &&
          existing.receiptBookId === null &&
          existing.receiptBookAssignmentId === null;
    if (!sameEntryPayload(existing, existingAtts, input) || !slipMatches) {
      throw new LedgerError('IDEMPOTENCY_CONFLICT');
    }
    const [receipt] = await w.select(tables.receipts, eq(tables.receipts.entryId, existing.id));
    return { entry: existing, receipt: receipt ?? null, replay: true };
  }

  // Business-date bounds & period locks
  const diffDays = (parseUtcDayMs(today) - parseUtcDayMs(entryDate)) / MS_PER_DAY;
  if (diffDays < 0) throw new LedgerError('FUTURE_DATE');
  const backdateDays = readIntSetting(tenantMeta.settings, 'backdateDays', DEFAULT_BACKDATE_DAYS);
  if (diffDays > backdateDays) throw new LedgerError('BACKDATE_EXCEEDED');

  const [locked] = await w.select(tables.periodLocks, eq(tables.periodLocks.period, entryDate.slice(0, 7)));
  if (locked) throw new LedgerError('PERIOD_LOCKED');

  // Resolve and validate every referenced entity through tenantDb (foreign keys don't prove tenancy)
  const fund = await w.require(tables.funds, input.fundId);
  if (!fund.isActive) throw new LedgerError('FUND_INACTIVE');

  const head = await w.require(tables.heads, input.headId);
  if (!head.isActive) throw new LedgerError('HEAD_INACTIVE');
  if (head.isSystem && !opts.allowSystemHead) throw new LedgerError('SYSTEM_HEAD_FORBIDDEN');
  if (head.kind !== input.type) throw new LedgerError('HEAD_KIND_MISMATCH');
  if (head.scope === 'fund') {
    const allowedFunds = await w.select(tables.headFunds, eq(tables.headFunds.headId, head.id));
    if (!allowedFunds.some((hf) => hf.fundId === fund.id)) throw new LedgerError('HEAD_NOT_IN_FUND');
  }

  if (input.subtypeId) {
    const subtype = await w.require(tables.headSubtypes, input.subtypeId);
    if (subtype.headId !== head.id) throw new LedgerError('SUBTYPE_MISMATCH');
    if (!subtype.isActive) throw new LedgerError('SUBTYPE_INACTIVE');
  }

  const paymentMethod = await w.require(tables.paymentMethods, input.paymentMethodId);
  if (!paymentMethod.isActive) throw new LedgerError('PAYMENT_METHOD_INACTIVE');

  const donorId = input.type === 'income' ? input.donorId : null;
  if (donorId) {
    const donor = await w.require(tables.donors, donorId);
    if (!donor.isActive) throw new LedgerError('DONOR_INACTIVE');
  }

  if (input.type === 'expense' && !opts.allowSystemHead) {
    const voucherAbove = readIntSetting(tenantMeta.settings, 'voucherRequiredAbove', DEFAULT_VOUCHER_REQUIRED_ABOVE);
    if (input.amount >= voucherAbove && input.attachments.length === 0) {
      throw new LedgerError('VOUCHER_REQUIRED');
    }
    if (input.attachments.length > 0 && !opts.vouchersVerified) {
      throw new LedgerError('INVALID_ATTACHMENT');
    }
  }

  const paperPage =
    input.type === 'income'
      ? await resolveReceiptBookPageTx(w, ctx, input.slipNumber)
      : { slipNumber: null, receiptBookId: null, receiptBookAssignmentId: null, bookNumber: null };

  // Step 3: Resolve / auto-create ledger accounts
  const liqType = liquidAccountType(paymentMethod.type);
  const liqPmId = liqType === 'asset_cash' ? null : paymentMethod.id;
  const liquidAcc = await w.ensureLedgerAccount({
    fundId: fund.id,
    type: liqType,
    headId: null,
    paymentMethodId: liqPmId,
    key: accountKey(fund.id, liqType, null, liqPmId),
    name: liqType === 'asset_cash' ? `${fund.code} Cash` : `${fund.code} ${paymentMethod.label}`,
  });
  const headAcc = await w.ensureLedgerAccount({
    fundId: fund.id,
    type: input.type,
    headId: head.id,
    paymentMethodId: null,
    key: accountKey(fund.id, input.type, head.id, null),
    name: `${fund.code} ${head.name}`,
  });

  // Step 4: Insert draft entry
  const entryId = ulid();
  await w.insert(tables.journalEntries, {
    id: entryId,
    type: input.type,
    status: 'draft',
    entryDate,
    fiscalYear: fy,
    fundId: fund.id,
    headId: head.id,
    subtypeId: input.subtypeId,
    donorId,
    paymentMethodId: paymentMethod.id,
    amount: input.amount,
    isInKind: false,
    memo: input.memo,
    slipNumber: paperPage.slipNumber,
    receiptBookId: paperPage.receiptBookId,
    receiptBookAssignmentId: paperPage.receiptBookAssignmentId,
    payerName: input.type === 'income' ? input.payerName : null,
    reversesEntryId: null,
    reversalReason: null,
    idempotencyKey: input.idempotencyKey,
    createdBy: ctx.user.id,
    actorUserId: ctx.actor.id,
    impersonationSessionId: ctx.impersonation?.id ?? null,
    postedAt: null,
    createdAt: now,
  });

  // Step 5: Insert balanced lines (fund_id & head_id come from resolved accounts)
  for (const line of buildLineSpec(input, liquidAcc, headAcc)) {
    await w.insert(tables.journalLines, {
      id: ulid(),
      entryId,
      ...line,
    });
  }

  // Step 6: Post entry (triggers enforce I1, I5, I6, I9, I10)
  const posted = await w.update(tables.journalEntries, entryId, { status: 'posted', postedAt: now });
  if (!posted) throw new Error('posted entry missing after update');

  await insertEntryAttachments(w, ctx, posted.id, input.attachments, now);

  // Step 8: Gapless receipt number (income only)
  let receipt: ReceiptRow | null = null;
  if (input.type === 'income') {
    const seq = await w.nextReceiptSeq();
    const receiptNo = formatReceiptNo(tenantMeta.receiptPrefix, seq);
    const shareToken = randomBytes(24).toString('base64url');
    receipt = await w.insert(tables.receipts, {
      id: ulid(),
      entryId: posted.id,
      year: fy,
      seq,
      receiptNo,
      donorId,
      shareToken,
      pdfKey: null,
      voidedByEntryId: null,
      issuedAt: now,
    });
  }

  // Step 9: Audit in the same transaction (never include shareToken)
  await audit(w, ctx, {
    action: 'entry.post',
    entityType: 'journal_entry',
    entityId: posted.id,
    before: null,
    after: {
      type: posted.type,
      entryDate: posted.entryDate,
      fiscalYear: posted.fiscalYear,
      fundId: posted.fundId,
      headId: posted.headId,
      subtypeId: posted.subtypeId,
      donorId: posted.donorId,
      paymentMethodId: posted.paymentMethodId,
      amount: posted.amount,
      isInKind: posted.isInKind,
      receiptNo: receipt?.receiptNo ?? null,
      slipNumber: posted.slipNumber,
      receiptBookId: posted.receiptBookId,
      receiptBookAssignmentId: posted.receiptBookAssignmentId,
      attachmentCount: input.attachments.length,
      idempotencyKey: posted.idempotencyKey,
    },
    ipAddress: opts.ipAddress ?? null,
    userAgent: opts.userAgent ?? null,
  });

  return { entry: posted, receipt, replay: false };
}

/**
 * The ONLY writer of cash/bank/mobile income and expense journal entries (LEDGER_RULES §4, §5.1, §5.2).
 * Executes all 9 posting steps inside one `withWrite()` transaction via `ledgerWriter: true`,
 * guaranteeing atomic account provisioning, trigger checks, gapless receipt numbers, and audit logging.
 */
export async function postEntry(
  ctx: Ctx,
  deps: LedgerDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<PostEntryResultData>> {
  const parsed = postEntrySchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    assertWritable(ctx);
    // Coarse capability check before acquiring the write lock; fine-grained scope/date runs inside the tx.
    if (input.type === 'expense') requireCan(ctx, 'entry.expense', {}, now);
    else requireHasCapability(ctx, 'entry.income');
    validateAttachments(ctx.tenant.id, input.attachments);

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });
    const vouchersVerified = await verifyEntryUploads(tdb, ctx, input);
    const result = await tdb.write((w) =>
      postEntryTx(w, ctx, input, {
        now,
        vouchersVerified,
        ipAddress: opts.ipAddress,
        userAgent: opts.userAgent,
      }),
    );

    return { ok: true, data: result };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'entry.post',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

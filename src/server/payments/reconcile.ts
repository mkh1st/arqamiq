import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  createTenantDb,
  tables,
  type Ctx,
  type PaymentIntentRow,
  type TenantDbDeps,
} from '@/db/repo';
import { todayDhaka } from '@/lib/date';
import { normalizeBdMobile } from '@/lib/mobile';
import { MAX_POISHA } from '@/lib/money';
import { trimText } from '@/lib/text';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, can, effectiveRule, hasCapability, requireCan, requireHasCapability } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from '@/server/ledger/errors';
import {
  DEFAULT_BACKDATE_DAYS,
  isValidTenantR2Key,
  postEntryTx,
  type JournalEntryRow,
  type ReceiptRow,
} from '@/server/ledger/post';
import {
  attachmentInputSchema,
  entryDateSchema,
  poishaAmountSchema,
  type AttachmentInput,
} from '@/server/ledger/schemas';
import { MAX_GET_EXPIRES_SEC, MIME_EXT, readR2Env, signR2Url } from '@/server/uploads/r2';
import { listTenantBanglaQrDisplays, type BanglaQrDisplayDto } from './banglaqr';
import { sanitizeGatewayPayload } from './bkash';

export const MANUAL_PAYMENT_PROVIDERS = ['bangla_qr', 'bank'] as const;
export type ManualPaymentProvider = (typeof MANUAL_PAYMENT_PROVIDERS)[number];

const requiredId = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1, 'required')
  .refine((v) => v.length <= 64, 'tooLong');

const optionalNullableId = z
  .string()
  .transform((v) => {
    const t = trimText(v);
    return t.length === 0 ? null : t;
  })
  .refine((v) => v === null || v.length <= 64, 'tooLong')
  .nullish()
  .transform((v) => v ?? null);

const optionalNullableText = (max: number) =>
  z
    .string()
    .transform((v) => {
      const t = trimText(v);
      return t.length === 0 ? null : t;
    })
    .refine((v) => v === null || v.length <= max, 'tooLong')
    .nullish()
    .transform((v) => v ?? null);

const optionalNormalizedMobile = z
  .string()
  .transform((v) => trimText(v))
  .nullish()
  .transform((v, ctx): string | null => {
    if (!v || v.length === 0) return null;
    const normalized = normalizeBdMobile(v);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: 'invalid' });
      return null;
    }
    return normalized;
  });

export const submitManualPaymentSchema = z.object({
  provider: z.enum(MANUAL_PAYMENT_PROVIDERS),
  paymentMethodId: requiredId,
  fundId: requiredId,
  headId: requiredId,
  subtypeId: optionalNullableId,
  donorId: optionalNullableId,
  payerMobile: optionalNormalizedMobile,
  payerName: optionalNullableText(120),
  bankName: optionalNullableText(120),
  reference: optionalNullableText(120),
  note: optionalNullableText(500),
  amount: poishaAmountSchema,
  slip: attachmentInputSchema.nullable().optional().default(null),
});

export type SubmitManualPaymentInput = z.infer<typeof submitManualPaymentSchema>;

export const reconcilePaymentSchema = z.object({
  intentId: requiredId,
  providerTxnId: z
    .string()
    .transform((v) => trimText(v).replace(/\s+/g, ' '))
    .refine((v) => v.length >= 1, 'required')
    .refine((v) => v.length <= 120, 'tooLong'),
  entryDate: entryDateSchema.optional(),
  feePoisha: z
    .number()
    .int('invalid')
    .min(0, 'invalid')
    .max(MAX_POISHA, 'tooLarge')
    .nullish()
    .transform((v) => v ?? 0),
  payerName: optionalNullableText(120),
  memo: optionalNullableText(500),
});

export type ReconcilePaymentInput = z.infer<typeof reconcilePaymentSchema>;

export const rejectPaymentSchema = z.object({
  intentId: requiredId,
  reason: z
    .string()
    .transform(trimText)
    .refine((v) => v.length >= 1, 'required')
    .refine((v) => v.length <= 300, 'tooLong'),
});

export type RejectPaymentInput = z.infer<typeof rejectPaymentSchema>;

export interface ReconcileAuditOpts {
  now?: Date;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface SubmitManualPaymentResultData {
  intent: PaymentIntentRow;
}

export interface ReconcilePaymentResultData {
  intent: PaymentIntentRow;
  entry: JournalEntryRow;
  receipt: ReceiptRow | null;
  feeEntry: JournalEntryRow | null;
}

export interface RejectPaymentResultData {
  intent: PaymentIntentRow;
}

export interface PendingSlipUrlData {
  url: string;
  expiresInSec: number;
}

export interface PaymentMethodSummaryDto {
  id: string;
  type: 'cash' | 'bank' | 'bkash' | 'nagad' | 'bangla_qr';
  label: string;
  accountNumber: string | null;
}

export interface WorkspaceFundOption {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isDefault: boolean;
  isRestricted: boolean;
}

export interface WorkspaceHeadOption {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  scope: 'global' | 'fund';
  allowedFundIds: string[];
}

export interface WorkspaceSubtypeOption {
  id: string;
  headId: string;
  code: string;
  name: string;
  nameBn: string | null;
}

export interface PaymentIntentWorkspaceDto {
  id: string;
  provider: 'bkash' | 'bangla_qr' | 'bank';
  status: 'created' | 'pending' | 'paid' | 'failed' | 'cancelled' | 'expired' | 'reconciled';
  paymentMethodId: string;
  paymentMethodLabel: string;
  paymentMethodType: 'cash' | 'bank' | 'bkash' | 'nagad' | 'bangla_qr' | null;
  amount: number;
  fundId: string;
  fundName: string;
  fundNameBn: string | null;
  headId: string;
  headName: string;
  headNameBn: string | null;
  subtypeId: string | null;
  subtypeName: string | null;
  subtypeNameBn: string | null;
  donorId: string | null;
  donorName: string | null;
  donorCode: string | null;
  payerMobile: string | null;
  payerName: string | null;
  bankName: string | null;
  reference: string | null;
  note: string | null;
  hasSlip: boolean;
  slipMime: string | null;
  slipSizeBytes: number | null;
  providerTxnId: string | null;
  entryId: string | null;
  receiptNo: string | null;
  submittedBy: string | null;
  submittedByName: string | null;
  reconciledBy: string | null;
  reconciledByName: string | null;
  rejectionReason: string | null;
  providerConfirmed: boolean;
  lastPostError: string | null;
  feePoisha: number;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface PaymentsWorkspaceDto {
  slug: string;
  locale: 'bn' | 'en';
  writable: boolean;
  canReconcile: boolean;
  isCollector: boolean;
  today: string;
  minDate: string;
  banglaQrDisplays: BanglaQrDisplayDto[];
  banglaQrMethods: PaymentMethodSummaryDto[];
  bankMethods: PaymentMethodSummaryDto[];
  funds: WorkspaceFundOption[];
  heads: WorkspaceHeadOption[];
  subtypes: WorkspaceSubtypeOption[];
  pendingIntents: PaymentIntentWorkspaceDto[];
  recentIntents: PaymentIntentWorkspaceDto[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readOptionalString(obj: Record<string, unknown> | null, key: string): string | null {
  if (!obj) return null;
  const val = obj[key];
  if (typeof val !== 'string') return null;
  const trimmed = trimText(val);
  return trimmed.length > 0 ? trimmed : null;
}

function parseSlipFromPayload(tenantId: string, rawPayload: unknown): AttachmentInput | null {
  if (!isRecord(rawPayload) || !isRecord(rawPayload.slip)) return null;
  const parsed = attachmentInputSchema.safeParse(rawPayload.slip);
  if (!parsed.success) return null;
  if (!isValidTenantR2Key(tenantId, parsed.data.r2Key)) return null;
  return parsed.data;
}

function validateSlipOrThrow(tenantId: string, slip: AttachmentInput | null): void {
  if (!slip) return;
  if (!isValidTenantR2Key(tenantId, slip.r2Key) || !slip.r2Key.endsWith(`.${MIME_EXT[slip.mime]}`)) {
    throw new LedgerError('INVALID_ATTACHMENT');
  }
}

function readIntSetting(settings: Readonly<Record<string, unknown>>, key: string, fallback: number): number {
  const v = settings[key];
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : fallback;
}

function shiftEntryDate(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!) + deltaDays * 86_400_000);
  const yy = String(dt.getUTCFullYear()).padStart(4, '0');
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Submits a pending Bangla QR or Bank Transfer payment intent for manual cashier reconciliation.
 * Enforces `assertWritable`, `collector+` role, `entry.income` head scope/today rules,
 * tenant ownership of all referenced master records, and optional R2 slip key validation.
 */
export async function submitManualPaymentIntent(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  opts: ReconcileAuditOpts = {},
): Promise<ActionResult<SubmitManualPaymentResultData>> {
  const parsed = submitManualPaymentSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    assertWritable(ctx);
    requireHasCapability(ctx, 'entry.income');
    validateSlipOrThrow(ctx.tenant.id, input.slip);

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });
    const row = await tdb.write(async (w) => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const entryDate = todayDhaka(now);
      const incomeRule = effectiveRule(ctx, 'entry.income');
      const assignedHeadIds =
        incomeRule === 'assignedHeadToday' || incomeRule === 'assignedHead'
          ? (await w.select(tables.memberHeadScopes, eq(tables.memberHeadScopes.membershipId, ctx.membership.id))).map(
              (s) => s.headId,
            )
          : undefined;
      requireCan(ctx, 'entry.income', { headId: input.headId, assignedHeadIds, entryDate }, now);

      const paymentMethod = await w.require(tables.paymentMethods, input.paymentMethodId);
      if (!paymentMethod.isActive) throw new LedgerError('PAYMENT_METHOD_INACTIVE');
      if (paymentMethod.type !== input.provider) {
        throw new LedgerError('INVALID_INPUT', { paymentMethodId: ['invalid'] });
      }

      const fund = await w.require(tables.funds, input.fundId);
      if (!fund.isActive) throw new LedgerError('FUND_INACTIVE');

      const head = await w.require(tables.heads, input.headId);
      if (!head.isActive) throw new LedgerError('HEAD_INACTIVE');
      if (head.isSystem) throw new LedgerError('SYSTEM_HEAD_FORBIDDEN');
      if (head.kind !== 'income') throw new LedgerError('HEAD_KIND_MISMATCH');
      if (head.scope === 'fund') {
        const allowedFunds = await w.select(tables.headFunds, eq(tables.headFunds.headId, head.id));
        if (!allowedFunds.some((hf) => hf.fundId === fund.id)) throw new LedgerError('HEAD_NOT_IN_FUND');
      }

      if (input.subtypeId) {
        const subtype = await w.require(tables.headSubtypes, input.subtypeId);
        if (subtype.headId !== head.id) throw new LedgerError('SUBTYPE_MISMATCH');
        if (!subtype.isActive) throw new LedgerError('SUBTYPE_INACTIVE');
      }

      if (input.donorId) {
        const donor = await w.require(tables.donors, input.donorId);
        if (!donor.isActive) throw new LedgerError('DONOR_INACTIVE');
      }

      const sanitizedPayload = sanitizeGatewayPayload({
        submittedBy: ctx.user.id,
        bankName: input.provider === 'bank' ? input.bankName : null,
        reference: input.reference,
        payerName: input.payerName,
        note: input.note,
        slip: input.slip,
      });

      const created = await w.insert(tables.paymentIntents, {
        id: ulid(),
        paymentMethodId: paymentMethod.id,
        provider: input.provider,
        providerRef: input.reference,
        providerTxnId: null,
        amount: input.amount,
        fundId: fund.id,
        headId: head.id,
        subtypeId: input.subtypeId,
        donorId: input.donorId,
        pledgeId: null,
        payerMobile: input.payerMobile,
        status: 'pending',
        rawPayload: sanitizedPayload,
        entryId: null,
        reconciledBy: null,
        createdAt: now,
        updatedAt: now,
      });

      await audit(w, ctx, {
        action: 'payment_intent.submit',
        entityType: 'payment_intent',
        entityId: created.id,
        before: null,
        after: {
          status: 'pending',
          provider: created.provider,
          paymentMethodId: created.paymentMethodId,
          fundId: created.fundId,
          headId: created.headId,
          subtypeId: created.subtypeId,
          donorId: created.donorId,
          amount: created.amount,
          reference: input.reference,
          hasSlip: Boolean(input.slip),
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return created;
    });

    return { ok: true, data: { intent: row } };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'payment_intent.submit',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/**
 * Cashier / Institution Admin manual reconciliation of a pending payment intent.
 * Runs atomically inside one `tdb.write()` serialized transaction:
 *  - Prevents double-reconciliation (`ALREADY_RECONCILED`)
 *  - Enforces unique `(provider, providerTxnId)` (`PAYMENT_DUPLICATE_TXN`)
 *  - Posts GROSS income (`idempotencyKey: 'pi:' + intent.id`) with optional slip attachment
 *  - If `feePoisha > 0`, posts a SEPARATE `GATEWAY_FEE` expense (`idempotencyKey: 'pi-fee:' + intent.id`)
 *  - Updates intent status to `reconciled`, sets `reconciledBy`, and writes `payment_intent.reconcile` audit
 */
export async function reconcilePaymentIntent(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  opts: ReconcileAuditOpts = {},
): Promise<ActionResult<ReconcilePaymentResultData>> {
  const parsed = reconcilePaymentSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    assertWritable(ctx);
    requireCan(ctx, 'donor.manage');

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });
    const data = await tdb.write(async (w): Promise<ReconcilePaymentResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const intent = await w.require(tables.paymentIntents, input.intentId);

      if (intent.status === 'reconciled' || intent.status === 'paid' || intent.entryId !== null) {
        throw new LedgerError('ALREADY_RECONCILED');
      }
      if (intent.status !== 'pending' && intent.status !== 'created') {
        throw new LedgerError('PAYMENT_NOT_COMPLETED');
      }

      const [sameTenantDup] = await w.select(
        tables.paymentIntents,
        and(
          eq(tables.paymentIntents.provider, intent.provider),
          eq(tables.paymentIntents.providerTxnId, input.providerTxnId),
        ),
      );
      if (sameTenantDup) {
        throw new LedgerError('PAYMENT_DUPLICATE_TXN');
      }

      const rawObj = isRecord(intent.rawPayload) ? intent.rawPayload : null;
      const slipAtt = parseSlipFromPayload(ctx.tenant.id, intent.rawPayload);
      const entryDate = input.entryDate ?? todayDhaka(now);
      const payerName = input.payerName ?? readOptionalString(rawObj, 'payerName');
      const defaultLabel = intent.provider === 'bank' ? 'Bank' : intent.provider === 'bangla_qr' ? 'Bangla QR' : 'bKash';
      const memo = input.memo ?? readOptionalString(rawObj, 'note') ?? `${defaultLabel} ${input.providerTxnId}`;

      const incomePost = await postEntryTx(
        w,
        ctx,
        {
          type: 'income',
          fundId: intent.fundId,
          headId: intent.headId,
          subtypeId: intent.subtypeId,
          paymentMethodId: intent.paymentMethodId,
          amount: intent.amount,
          entryDate,
          donorId: intent.donorId,
          payerName,
          memo,
          idempotencyKey: `pi:${intent.id}`,
          attachments: slipAtt ? [slipAtt] : [],
        },
        { now, ipAddress: opts.ipAddress ?? null, userAgent: opts.userAgent ?? null },
      );

      let feeEntry: JournalEntryRow | null = null;
      if (input.feePoisha > 0) {
        const [gatewayFeeHead] = await w.select(
          tables.heads,
          and(eq(tables.heads.code, 'GATEWAY_FEE'), eq(tables.heads.kind, 'expense'), eq(tables.heads.isActive, true)),
        );
        if (!gatewayFeeHead) throw new LedgerError('NOT_FOUND');

        const feePost = await postEntryTx(
          w,
          ctx,
          {
            type: 'expense',
            fundId: intent.fundId,
            headId: gatewayFeeHead.id,
            subtypeId: null,
            paymentMethodId: intent.paymentMethodId,
            amount: input.feePoisha,
            entryDate,
            memo: `${defaultLabel} fee ${input.providerTxnId}`,
            idempotencyKey: `pi-fee:${intent.id}`,
            attachments: [],
          },
          {
            now,
            ipAddress: opts.ipAddress ?? null,
            userAgent: opts.userAgent ?? null,
            allowSystemHead: true,
          },
        );
        feeEntry = feePost.entry;
      }

      const nextPayload = sanitizeGatewayPayload({
        ...(rawObj ?? {}),
        reconcile: {
          providerTxnId: input.providerTxnId,
          entryDate,
          feePoisha: input.feePoisha,
          feeEntryId: feeEntry?.id ?? null,
          reconciledBy: ctx.user.id,
          reconciledAt: now.toISOString(),
        },
      });

      const updated = await w.update(tables.paymentIntents, intent.id, {
        status: 'reconciled',
        providerTxnId: input.providerTxnId,
        entryId: incomePost.entry.id,
        reconciledBy: ctx.user.id,
        rawPayload: nextPayload,
        updatedAt: now,
      });
      if (!updated) throw new LedgerError('NOT_FOUND');

      await audit(w, ctx, {
        action: 'payment_intent.reconcile',
        entityType: 'payment_intent',
        entityId: updated.id,
        before: { status: intent.status, entryId: intent.entryId },
        after: {
          status: 'reconciled',
          provider: updated.provider,
          providerTxnId: input.providerTxnId,
          entryDate,
          entryId: incomePost.entry.id,
          feeEntryId: feeEntry?.id ?? null,
          amount: updated.amount,
          feePoisha: input.feePoisha,
          receiptNo: incomePost.receipt?.receiptNo ?? null,
          reconciledBy: ctx.user.id,
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return {
        intent: updated,
        entry: incomePost.entry,
        receipt: incomePost.receipt,
        feeEntry,
      };
    });

    return { ok: true, data };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'payment_intent.reconcile',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/**
 * Cashier / Institution Admin rejection of a pending payment intent (`status -> 'cancelled'`).
 */
export async function rejectPendingPaymentIntent(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  opts: ReconcileAuditOpts = {},
): Promise<ActionResult<RejectPaymentResultData>> {
  const parsed = rejectPaymentSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    assertWritable(ctx);
    requireCan(ctx, 'donor.manage');

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });
    const updated = await tdb.write(async (w) => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const intent = await w.require(tables.paymentIntents, input.intentId);
      if (intent.status === 'reconciled' || intent.status === 'paid' || intent.entryId !== null) {
        throw new LedgerError('ALREADY_RECONCILED');
      }
      if (intent.status !== 'pending' && intent.status !== 'created') {
        throw new LedgerError('PAYMENT_NOT_COMPLETED');
      }

      const rawObj = isRecord(intent.rawPayload) ? intent.rawPayload : {};
      const nextPayload = sanitizeGatewayPayload({
        ...rawObj,
        rejection: {
          reason: input.reason,
          rejectedBy: ctx.user.id,
          rejectedAt: now.toISOString(),
        },
      });

      const row = await w.update(tables.paymentIntents, intent.id, {
        status: 'cancelled',
        reconciledBy: ctx.user.id,
        rawPayload: nextPayload,
        updatedAt: now,
      });
      if (!row) throw new LedgerError('NOT_FOUND');

      await audit(w, ctx, {
        action: 'payment_intent.reject',
        entityType: 'payment_intent',
        entityId: row.id,
        before: { status: intent.status },
        after: {
          status: 'cancelled',
          provider: row.provider,
          reason: input.reason,
          rejectedBy: ctx.user.id,
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return row;
    });

    return { ok: true, data: { intent: updated } };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'payment_intent.reject',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/**
 * Cashier / Institution Admin presigned GET URL for a bank transfer or QR slip attached to a payment intent.
 */
export async function getPendingPaymentSlipUrl(
  ctx: Ctx,
  deps: TenantDbDeps,
  env: Record<string, string | undefined>,
  intentId: string,
  now: Date = new Date(),
): Promise<ActionResult<PendingSlipUrlData>> {
  const idParsed = requiredId.safeParse(intentId);
  if (!idParsed.success) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: { intentId: ['required'] } };
  }

  try {
    requireCan(ctx, 'donor.manage');
    const tdb = createTenantDb(ctx, deps);
    const intent = await tdb.require(tables.paymentIntents, idParsed.data);

    if (!isRecord(intent.rawPayload) || !isRecord(intent.rawPayload.slip)) {
      throw new LedgerError('NOT_FOUND');
    }
    const rawKey = intent.rawPayload.slip.r2Key;
    if (typeof rawKey !== 'string' || !isValidTenantR2Key(ctx.tenant.id, rawKey)) {
      throw new LedgerError('INVALID_ATTACHMENT');
    }

    const cfg = readR2Env(env);
    const url = signR2Url(cfg, {
      method: 'GET',
      key: rawKey,
      expiresInSec: MAX_GET_EXPIRES_SEC,
      now,
    });
    return { ok: true, data: { url, expiresInSec: MAX_GET_EXPIRES_SEC } };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'payment_intent.slipUrl',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/**
 * Loads the `/t/[slug]/payments` workspace:
 *  - Active Bangla QR cards (with static QR payloads, never exposing secrets)
 *  - Active bank & bangla_qr payment methods
 *  - Form options (active funds, income heads respecting collector head scope & fund scope, subtypes)
 *  - Pending reconciliation queue (cashier/admin sees all; collector sees own pending submissions)
 *  - Recent reconciled/cancelled/paid intents (same visibility rule)
 */
export async function getPaymentsWorkspace(
  ctx: Ctx,
  deps: TenantDbDeps,
  locale: 'bn' | 'en' = 'bn',
  now: Date = new Date(),
): Promise<PaymentsWorkspaceDto> {
  if (!hasCapability(ctx, 'entry.income') && !can(ctx, 'donor.manage') && !can(ctx, 'report.own') && !can(ctx, 'report.all')) {
    requireCan(ctx, 'entry.income');
  }
  const tdb = createTenantDb(ctx, deps);
  const isCollector = !can(ctx, 'report.all');
  const canReconcile = can(ctx, 'donor.manage');
  const today = todayDhaka(now);

  const [
    tenantMeta,
    banglaQrDisplays,
    rawFunds,
    rawHeads,
    rawHeadFunds,
    rawSubtypes,
    rawPms,
    rawIntents,
    rawDonors,
    rawReceipts,
    rawScopes,
    members,
  ] = await Promise.all([
    tdb.tenantMeta(),
    listTenantBanglaQrDisplays(ctx, deps, locale),
    tdb.select(tables.funds),
    tdb.select(tables.heads),
    tdb.select(tables.headFunds),
    tdb.select(tables.headSubtypes),
    tdb.select(tables.paymentMethods),
    tdb.select(tables.paymentIntents),
    tdb.select(tables.donors),
    tdb.select(tables.receipts),
    isCollector
      ? tdb.select(tables.memberHeadScopes, eq(tables.memberHeadScopes.membershipId, ctx.membership.id))
      : Promise.resolve([]),
    tdb.listTenantMembers(),
  ]);

  const headFundMap = new Map<string, string[]>();
  for (const hf of rawHeadFunds) {
    const arr = headFundMap.get(hf.headId) ?? [];
    arr.push(hf.fundId);
    headFundMap.set(hf.headId, arr);
  }

  const assignedHeadIds = isCollector ? new Set(rawScopes.map((s) => s.headId)) : null;

  const funds: WorkspaceFundOption[] = rawFunds
    .filter((f) => f.isActive)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((f) => ({
      id: f.id,
      code: f.code,
      name: f.name,
      nameBn: f.nameBn,
      isDefault: f.isDefault,
      isRestricted: f.isRestricted,
    }));

  const heads: WorkspaceHeadOption[] = rawHeads
    .filter((h) => h.isActive && !h.isSystem && h.kind === 'income')
    .filter((h) => !assignedHeadIds || assignedHeadIds.has(h.id))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((h) => ({
      id: h.id,
      code: h.code,
      name: h.name,
      nameBn: h.nameBn,
      scope: h.scope,
      allowedFundIds: headFundMap.get(h.id) ?? [],
    }));

  const allowedHeadSet = new Set(heads.map((h) => h.id));
  const subtypes: WorkspaceSubtypeOption[] = rawSubtypes
    .filter((s) => s.isActive && allowedHeadSet.has(s.headId))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code))
    .map((s) => ({
      id: s.id,
      headId: s.headId,
      code: s.code,
      name: s.name,
      nameBn: s.nameBn,
    }));

  const activePms = rawPms
    .filter((pm) => pm.isActive)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  const banglaQrMethods: PaymentMethodSummaryDto[] = activePms
    .filter((pm) => pm.type === 'bangla_qr')
    .map((pm) => ({ id: pm.id, type: pm.type, label: pm.label, accountNumber: pm.accountNumber }));

  const bankMethods: PaymentMethodSummaryDto[] = activePms
    .filter((pm) => pm.type === 'bank')
    .map((pm) => ({ id: pm.id, type: pm.type, label: pm.label, accountNumber: pm.accountNumber }));

  const fundById = new Map(rawFunds.map((f) => [f.id, f]));
  const headById = new Map(rawHeads.map((h) => [h.id, h]));
  const subtypeById = new Map(rawSubtypes.map((s) => [s.id, s]));
  const pmById = new Map(rawPms.map((p) => [p.id, p]));
  const donorById = new Map(rawDonors.map((d) => [d.id, d]));
  const receiptByEntryId = new Map(rawReceipts.map((r) => [r.entryId, r]));
  const memberNameByUserId = new Map(members.map((m) => [m.userId, m.name]));

  const mapIntent = (row: PaymentIntentRow): PaymentIntentWorkspaceDto => {
    const rawObj = isRecord(row.rawPayload) ? row.rawPayload : null;
    const slip = parseSlipFromPayload(ctx.tenant.id, row.rawPayload);
    const reconcileObj = rawObj && isRecord(rawObj.reconcile) ? rawObj.reconcile : null;
    const rejectionObj = rawObj && isRecord(rawObj.rejection) ? rawObj.rejection : null;

    const submittedBy = readOptionalString(rawObj, 'submittedBy');
    const fund = fundById.get(row.fundId);
    const head = headById.get(row.headId);
    const subtype = row.subtypeId ? subtypeById.get(row.subtypeId) : undefined;
    const pm = pmById.get(row.paymentMethodId);
    const donor = row.donorId ? donorById.get(row.donorId) : undefined;
    const receipt = row.entryId ? receiptByEntryId.get(row.entryId) : undefined;
    const rawFee = reconcileObj?.feePoisha;
    const feePoisha = typeof rawFee === 'number' && Number.isSafeInteger(rawFee) && rawFee > 0 ? rawFee : 0;

    return {
      id: row.id,
      provider: row.provider,
      status: row.status,
      paymentMethodId: row.paymentMethodId,
      paymentMethodLabel: pm?.label ?? row.provider,
      paymentMethodType: pm?.type ?? null,
      amount: row.amount,
      fundId: row.fundId,
      fundName: fund?.name ?? '',
      fundNameBn: fund?.nameBn ?? null,
      headId: row.headId,
      headName: head?.name ?? '',
      headNameBn: head?.nameBn ?? null,
      subtypeId: row.subtypeId,
      subtypeName: subtype?.name ?? null,
      subtypeNameBn: subtype?.nameBn ?? null,
      donorId: row.donorId,
      donorName: donor?.name ?? null,
      donorCode: donor?.donorCode ?? null,
      payerMobile: row.payerMobile,
      payerName: readOptionalString(rawObj, 'payerName'),
      bankName: readOptionalString(rawObj, 'bankName'),
      reference: readOptionalString(rawObj, 'reference') ?? row.providerRef,
      note: readOptionalString(rawObj, 'note'),
      hasSlip: slip !== null,
      slipMime: slip?.mime ?? null,
      slipSizeBytes: slip?.sizeBytes ?? null,
      providerTxnId: row.providerTxnId,
      entryId: row.entryId,
      receiptNo: receipt?.receiptNo ?? null,
      submittedBy,
      submittedByName: submittedBy ? (memberNameByUserId.get(submittedBy) ?? null) : null,
      reconciledBy: row.reconciledBy,
      reconciledByName: row.reconciledBy ? (memberNameByUserId.get(row.reconciledBy) ?? null) : null,
      rejectionReason: readOptionalString(rejectionObj, 'reason'),
      providerConfirmed:
        row.provider === 'bkash' && (Boolean(row.providerTxnId) || Boolean(rawObj && isRecord(rawObj.providerConfirmation))),
      lastPostError: row.provider === 'bkash' ? readOptionalString(rawObj, 'lastPostError') : null,
      feePoisha,
      createdAtIso: row.createdAt.toISOString(),
      updatedAtIso: row.updatedAt.toISOString(),
    };
  };

  const visibleIntents = rawIntents
    .map(mapIntent)
    .filter((item) => canReconcile || item.submittedBy === ctx.user.id);

  const pendingIntents = visibleIntents
    .filter((item) => item.status === 'pending' || item.status === 'created')
    .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));

  const recentIntents = visibleIntents
    .filter((item) => item.status === 'reconciled' || item.status === 'cancelled' || item.status === 'paid')
    .sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso))
    .slice(0, 30);

  const backdateDays = readIntSetting(tenantMeta.settings, 'backdateDays', DEFAULT_BACKDATE_DAYS);
  const minDate = isCollector ? today : shiftEntryDate(today, -backdateDays);

  return {
    slug: ctx.tenant.slug,
    locale,
    writable: ctx.writable,
    canReconcile,
    isCollector,
    today,
    minDate,
    banglaQrDisplays,
    banglaQrMethods,
    bankMethods,
    funds,
    heads,
    subtypes,
    pendingIntents,
    recentIntents,
  };
}

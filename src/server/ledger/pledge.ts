import { and, eq, type InferSelectModel } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps, type TenantWriter } from '@/db/repo';
import { todayDhaka } from '@/lib/date';
import type { ActiveReceiptBookRanges } from '@/lib/receipt-book-page';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, can, requireCan } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from './errors';
import { loadUserReceiptBookRanges, sameReceiptBookPageForReplay } from './receipt-book-page';
import {
  DEFAULT_BACKDATE_DAYS,
  postEntryTx,
  verifyEntryUploads,
  type JournalEntryRow,
  type PostEntryOpts,
  type ReceiptRow,
} from './post';
import {
  attachmentInputSchema,
  entryDateSchema,
  idempotencyKeySchema,
  poishaAmountSchema,
  trimText,
} from './schemas';

export const MAX_ADVANCE_PERIODS = 120;
const MIN_PLEDGE_YEAR = 2000;
const MAX_PLEDGE_YEAR = 2100;
const MONTHLY_PERIOD_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const YEARLY_PERIOD_RE = /^(\d{4})$/;

export type PledgeRow = InferSelectModel<typeof tables.pledges>;
export type PledgePeriodRow = InferSelectModel<typeof tables.pledgePeriods>;
export type PledgeAllocationRow = InferSelectModel<typeof tables.pledgeAllocations>;
export type PledgeFrequency = 'monthly' | 'yearly';
export type PledgeStatus = 'active' | 'paused' | 'cancelled' | 'completed';
export type PledgePeriodStatus = 'unpaid' | 'partial' | 'paid' | 'waived';
export type MatrixCellStatus = PledgePeriodStatus | 'not_yet';

const requiredId = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1, 'required')
  .refine((v) => v.length <= 64, 'tooLong');

const optionalNullableText = (max: number) =>
  z
    .string()
    .transform((v) => {
      const trimmed = trimText(v);
      return trimmed.length === 0 ? null : trimmed;
    })
    .refine((v) => v === null || v.length <= max, 'tooLong')
    .nullish()
    .transform((v) => v ?? null);

export function isValidPeriodForFrequency(period: string, frequency: PledgeFrequency): boolean {
  if (frequency === 'monthly') {
    const m = MONTHLY_PERIOD_RE.exec(period);
    if (!m) return false;
    const year = Number(m[1]);
    return year >= MIN_PLEDGE_YEAR && year <= MAX_PLEDGE_YEAR;
  }
  const m = YEARLY_PERIOD_RE.exec(period);
  if (!m) return false;
  const year = Number(m[1]);
  return year >= MIN_PLEDGE_YEAR && year <= MAX_PLEDGE_YEAR;
}

export function currentPeriodFor(frequency: PledgeFrequency, entryDate: string): string {
  return frequency === 'monthly' ? entryDate.slice(0, 7) : entryDate.slice(0, 4);
}

export function getPledgeArrears(
  pledge: PledgeRow,
  periods: readonly PledgePeriodRow[],
  today: string,
  year?: number,
): { count: number; amount: number } {
  const current = currentPeriodFor(pledge.frequency, today);
  const yearStart = year === undefined ? pledge.startPeriod : currentPeriodFor(pledge.frequency, `${year}-01-01`);
  const yearEnd = year === undefined ? current : currentPeriodFor(pledge.frequency, `${year}-12-31`);
  const start = pledge.startPeriod > yearStart ? pledge.startPeriod : yearStart;
  let end = current < yearEnd ? current : yearEnd;
  if (pledge.endPeriod && pledge.endPeriod < end) end = pledge.endPeriod;
  if (start > end) return { count: 0, amount: 0 };

  let count = 0;
  let amount = 0;
  let materialized = 0;
  for (const period of periods) {
    if (period.period < start || period.period > end) continue;
    materialized++;
    if (period.status === 'unpaid' || period.status === 'partial') {
      count++;
      amount += Math.max(0, period.dueAmount - period.paidAmount);
    }
  }

  if (pledge.status === 'active') {
    const elapsedYears = Number(end.slice(0, 4)) - Number(start.slice(0, 4));
    const elapsed = pledge.frequency === 'yearly'
      ? elapsedYears
      : elapsedYears * 12 + Number(end.slice(5)) - Number(start.slice(5));
    const missing = elapsed + 1 - materialized;
    count += missing;
    amount += missing * pledge.amount;
  }
  return { count, amount };
}

export function nextPeriod(period: string, frequency: PledgeFrequency): string {
  if (frequency === 'yearly') {
    return String(Number(period) + 1).padStart(4, '0');
  }
  const [yStr, mStr] = period.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (m === 12) return `${String(y + 1).padStart(4, '0')}-01`;
  return `${String(y).padStart(4, '0')}-${String(m + 1).padStart(2, '0')}`;
}

export function prevPeriod(period: string, frequency: PledgeFrequency): string {
  if (frequency === 'yearly') {
    return String(Number(period) - 1).padStart(4, '0');
  }
  const [yStr, mStr] = period.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (m === 1) return `${String(y - 1).padStart(4, '0')}-12`;
  return `${String(y).padStart(4, '0')}-${String(m - 1).padStart(2, '0')}`;
}

export function getIntlMonthLabels(
  year: number,
  locale: 'bn' | 'en',
): { month: string; period: string; shortLabel: string; longLabel: string }[] {
  const tag = locale === 'en' ? 'en-BD' : 'bn-BD';
  const shortFmt = new Intl.DateTimeFormat(tag, { month: 'short', timeZone: 'UTC' });
  const longFmt = new Intl.DateTimeFormat(tag, { month: 'long', timeZone: 'UTC' });
  const yearStr = String(year).padStart(4, '0');

  return Array.from({ length: 12 }, (_, idx) => {
    const dt = new Date(Date.UTC(year, idx, 1));
    const mm = String(idx + 1).padStart(2, '0');
    return {
      month: mm,
      period: `${yearStr}-${mm}`,
      shortLabel: shortFmt.format(dt),
      longLabel: longFmt.format(dt),
    };
  });
}

export const createPledgeSchema = z
  .object({
    donorId: requiredId,
    fundId: requiredId,
    headId: requiredId,
    subtypeId: optionalNullableText(64),
    frequency: z.enum(['monthly', 'yearly']),
    amount: poishaAmountSchema,
    startPeriod: z.string().transform(trimText),
    endPeriod: optionalNullableText(7),
    notes: optionalNullableText(500),
  })
  .superRefine((data, ctx) => {
    if (!isValidPeriodForFrequency(data.startPeriod, data.frequency)) {
      ctx.addIssue({ code: 'custom', path: ['startPeriod'], message: 'invalidPeriod' });
    }
    if (data.endPeriod !== null) {
      if (!isValidPeriodForFrequency(data.endPeriod, data.frequency)) {
        ctx.addIssue({ code: 'custom', path: ['endPeriod'], message: 'invalidPeriod' });
      } else if (
        isValidPeriodForFrequency(data.startPeriod, data.frequency) &&
        data.endPeriod < data.startPeriod
      ) {
        ctx.addIssue({ code: 'custom', path: ['endPeriod'], message: 'endBeforeStart' });
      }
    }
  });

export const updatePledgeAmountSchema = z.object({
  pledgeId: requiredId,
  amount: poishaAmountSchema,
});

export const pledgeIdSchema = z.object({
  pledgeId: requiredId,
});

export const recordPledgePaymentSchema = z.object({
  pledgeId: requiredId,
  fundId: optionalNullableText(64),
  headId: optionalNullableText(64),
  paymentMethodId: requiredId,
  amount: poishaAmountSchema,
  entryDate: entryDateSchema.optional(),
  memo: optionalNullableText(500),
  slipNumber: optionalNullableText(80),
  periodIds: z.array(requiredId).max(MAX_ADVANCE_PERIODS, 'tooMany').optional(),
  idempotencyKey: idempotencyKeySchema,
  attachments: z.array(attachmentInputSchema).max(5, 'tooMany').default([]),
});

export type CreatePledgeInput = z.infer<typeof createPledgeSchema>;
export type UpdatePledgeAmountInput = z.infer<typeof updatePledgeAmountSchema>;
export type RecordPledgePaymentInput = z.infer<typeof recordPledgePaymentSchema>;

export interface CreatePledgeResultData {
  pledge: PledgeRow;
  periods: PledgePeriodRow[];
}

export interface UpdatePledgeAmountResultData {
  pledge: PledgeRow;
}

export interface PledgeStatusChangeResultData {
  pledge: PledgeRow;
  changedPeriodsCount: number;
}

export interface RecordPledgePaymentResultData {
  entry: JournalEntryRow;
  receipt: ReceiptRow | null;
  allocations: PledgeAllocationRow[];
  allocatedAmount: number;
  extraDonationAmount: number;
  replay: boolean;
}

export interface PledgeMatrixCellDto {
  period: string;
  periodId: string | null;
  dueAmount: number;
  paidAmount: number;
  status: MatrixCellStatus;
}

export interface PledgeAllocatablePeriodDto {
  id: string;
  period: string;
  dueAmount: number;
  paidAmount: number;
  remainingAmount: number;
  status: 'unpaid' | 'partial';
}

export interface PledgePaymentHistoryDto {
  entryId: string;
  entryDate: string;
  amount: number;
  allocatedAmount: number;
  extraDonationAmount: number;
  receiptId: string | null;
  receiptNo: string | null;
  isVoided: boolean;
  canReverse: boolean;
  coveredPeriods: string[];
}

export interface PledgeCardDto {
  id: string;
  donorId: string;
  donorCode: string;
  donorName: string;
  donorNameBn: string | null;
  donorActive: boolean;
  fundId: string;
  fundCode: string;
  fundName: string;
  fundNameBn: string | null;
  headId: string;
  headCode: string;
  headName: string;
  headNameBn: string | null;
  subtypeId: string | null;
  subtypeName: string | null;
  subtypeNameBn: string | null;
  frequency: PledgeFrequency;
  amount: number;
  startPeriod: string;
  endPeriod: string | null;
  status: PledgeStatus;
  notes: string | null;
  arrearsCount: number;
  arrearsAmount: number;
  totalPaid: number;
  cells: PledgeMatrixCellDto[];
  allocatablePeriods: PledgeAllocatablePeriodDto[];
  recentPayments: PledgePaymentHistoryDto[];
}

export interface PledgeDonorOptionDto {
  id: string;
  donorCode: string;
  name: string;
  nameBn: string | null;
  mobile: string | null;
}

export interface PledgeFundOptionDto {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  isDefault: boolean;
  isRestricted: boolean;
}

export interface PledgeHeadOptionDto {
  id: string;
  code: string;
  name: string;
  nameBn: string | null;
  scope: 'global' | 'fund';
  allowedFundIds: string[];
}

export interface PledgeSubtypeOptionDto {
  id: string;
  headId: string;
  code: string;
  name: string;
  nameBn: string | null;
}

export interface PledgePaymentMethodOptionDto {
  id: string;
  type: 'cash' | 'bank' | 'bkash' | 'nagad' | 'bangla_qr';
  label: string;
}

export interface PledgesPageDataDto {
  year: number;
  currentPeriodMonthly: string;
  currentPeriodYearly: string;
  today: string;
  minDate: string;
  monthLabels: { month: string; period: string; shortLabel: string; longLabel: string }[];
  pledges: PledgeCardDto[];
  donors: PledgeDonorOptionDto[];
  funds: PledgeFundOptionDto[];
  heads: PledgeHeadOptionDto[];
  subtypes: PledgeSubtypeOptionDto[];
  paymentMethods: PledgePaymentMethodOptionDto[];
  receiptBookPages: ActiveReceiptBookRanges;
}

function zodFieldErrors(err: z.ZodError): Record<string, string[]> {
  return { ...z.flattenError(err).fieldErrors } as Record<string, string[]>;
}

function readIntSetting(settings: Readonly<Record<string, unknown>>, key: string, fallback: number): number {
  const v = settings[key];
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : fallback;
}

function shiftEntryDate(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!) + deltaDays * 86_400_000);
  return [
    String(dt.getUTCFullYear()).padStart(4, '0'),
    String(dt.getUTCMonth() + 1).padStart(2, '0'),
    String(dt.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

function missingPeriodsUpTo(
  pledge: Pick<PledgeRow, 'startPeriod' | 'endPeriod' | 'frequency'>,
  existingPeriods: ReadonlySet<string>,
  upToPeriod: string,
): string[] {
  const cap = pledge.endPeriod && pledge.endPeriod < upToPeriod ? pledge.endPeriod : upToPeriod;
  if (cap < pledge.startPeriod) return [];

  const missing: string[] = [];
  let cursor = pledge.startPeriod;
  while (cursor <= cap) {
    if (!existingPeriods.has(cursor)) {
      missing.push(cursor);
    }
    cursor = nextPeriod(cursor, pledge.frequency);
  }
  return missing;
}

async function ensurePeriodsUpTo(
  w: TenantWriter,
  pledge: PledgeRow,
  upToPeriod: string,
  defaultStatus: 'unpaid' | 'waived' = 'unpaid',
): Promise<PledgePeriodRow[]> {
  const existing = await w.select(tables.pledgePeriods, eq(tables.pledgePeriods.pledgeId, pledge.id));
  const existingSet = new Set(existing.map((p) => p.period));
  const toCreate = missingPeriodsUpTo(pledge, existingSet, upToPeriod);

  for (const period of toCreate) {
    const inserted = await w.insert(tables.pledgePeriods, {
      id: ulid(),
      pledgeId: pledge.id,
      period,
      dueAmount: pledge.amount,
      paidAmount: 0,
      status: defaultStatus,
    });
    existing.push(inserted);
  }

  return existing.sort((a, b) => a.period.localeCompare(b.period));
}

function sameAttachmentList(
  existingAtts: readonly { r2Key: string; mime: string; sizeBytes: number }[],
  inputAtts: readonly { r2Key: string; mime: string; sizeBytes: number }[],
): boolean {
  const left = existingAtts.map((a) => `${a.r2Key}|${a.mime}|${a.sizeBytes}`).sort();
  const right = inputAtts.map((a) => `${a.r2Key}|${a.mime}|${a.sizeBytes}`).sort();
  return left.length === right.length && left.every((val, i) => val === right[i]);
}

/**
 * Creates a new donor pledge commitment (off-ledger) and lazily generates `pledge_periods`
 * from `startPeriod` up to the current Asia/Dhaka period (`dueAmount` snapshot = `amount`).
 */
export async function createPledge(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<CreatePledgeResultData>> {
  const parsed = createPledgeSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: zodFieldErrors(parsed.error) };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    requireCan(ctx, 'donor.manage', {}, now);
    assertWritable(ctx);

    const tdb = createTenantDb(ctx, deps);
    const data = await tdb.write(async (w): Promise<CreatePledgeResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const donor = await w.require(tables.donors, input.donorId);
      if (!donor.isActive) throw new LedgerError('DONOR_INACTIVE');

      const fund = await w.require(tables.funds, input.fundId);
      if (!fund.isActive) throw new LedgerError('FUND_INACTIVE');

      const head = await w.require(tables.heads, input.headId);
      if (!head.isActive) throw new LedgerError('HEAD_INACTIVE');
      if (head.isSystem) throw new LedgerError('SYSTEM_HEAD_FORBIDDEN');
      if (head.kind !== 'income') throw new LedgerError('HEAD_KIND_MISMATCH');
      if (head.scope === 'fund') {
        const allowed = await w.select(tables.headFunds, eq(tables.headFunds.headId, head.id));
        if (!allowed.some((hf) => hf.fundId === fund.id)) throw new LedgerError('HEAD_NOT_IN_FUND');
      }

      if (input.subtypeId) {
        const subtype = await w.require(tables.headSubtypes, input.subtypeId);
        if (subtype.headId !== head.id) throw new LedgerError('SUBTYPE_MISMATCH');
        if (!subtype.isActive) throw new LedgerError('SUBTYPE_INACTIVE');
      }

      const pledge = await w.insert(tables.pledges, {
        id: ulid(),
        donorId: donor.id,
        fundId: fund.id,
        headId: head.id,
        subtypeId: input.subtypeId,
        frequency: input.frequency,
        amount: input.amount,
        startPeriod: input.startPeriod,
        endPeriod: input.endPeriod,
        status: 'active',
        notes: input.notes,
        createdBy: ctx.user.id,
        createdAt: now,
        updatedAt: now,
      });

      const currentPeriod = currentPeriodFor(pledge.frequency, todayDhaka(now));
      const periods = await ensurePeriodsUpTo(w, pledge, currentPeriod);

      await audit(w, ctx, {
        action: 'pledge.create',
        entityType: 'pledge',
        entityId: pledge.id,
        before: null,
        after: {
          donorId: pledge.donorId,
          fundId: pledge.fundId,
          headId: pledge.headId,
          subtypeId: pledge.subtypeId,
          frequency: pledge.frequency,
          amount: pledge.amount,
          startPeriod: pledge.startPeriod,
          endPeriod: pledge.endPeriod,
          generatedPeriodsCount: periods.length,
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return { pledge, periods };
    });

    return { ok: true, data };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'pledge.create',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/**
 * Updates `pledges.amount` for future lazily-generated periods only; existing `pledge_periods.due_amount`
 * snapshots are never rewritten (LEDGER_RULES §5.5).
 */
export async function updatePledgeAmount(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<UpdatePledgeAmountResultData>> {
  const parsed = updatePledgeAmountSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: zodFieldErrors(parsed.error) };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    requireCan(ctx, 'donor.manage', {}, now);
    assertWritable(ctx);

    const tdb = createTenantDb(ctx, deps);
    const data = await tdb.write(async (w): Promise<UpdatePledgeAmountResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const pledge = await w.require(tables.pledges, input.pledgeId);
      if (pledge.status === 'cancelled' || pledge.status === 'completed') {
        throw new LedgerError('PLEDGE_NOT_ACTIVE');
      }

      const updated = await w.update(tables.pledges, pledge.id, {
        amount: input.amount,
        updatedAt: now,
      });
      if (!updated) throw new LedgerError('NOT_FOUND');

      await audit(w, ctx, {
        action: 'pledge.amount.update',
        entityType: 'pledge',
        entityId: pledge.id,
        before: { amount: pledge.amount },
        after: { amount: updated.amount },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return { pledge: updated };
    });

    return { ok: true, data };
  } catch (err) {
    return mapLedgerError(err);
  }
}

async function pauseOrCancelPledge(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  targetStatus: 'paused' | 'cancelled',
  opts: PostEntryOpts = {},
): Promise<ActionResult<PledgeStatusChangeResultData>> {
  const parsed = pledgeIdSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: zodFieldErrors(parsed.error) };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    requireCan(ctx, 'donor.manage', {}, now);
    assertWritable(ctx);

    const tdb = createTenantDb(ctx, deps);
    const data = await tdb.write(async (w): Promise<PledgeStatusChangeResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const pledge = await w.require(tables.pledges, input.pledgeId);
      if (targetStatus === 'paused' && pledge.status !== 'active') {
        throw new LedgerError('PLEDGE_NOT_ACTIVE');
      }
      if (targetStatus === 'cancelled' && (pledge.status === 'cancelled' || pledge.status === 'completed')) {
        throw new LedgerError('PLEDGE_NOT_ACTIVE');
      }

      const currentPeriod = currentPeriodFor(pledge.frequency, todayDhaka(now));
      const periods =
        pledge.status === 'active'
          ? await ensurePeriodsUpTo(w, pledge, currentPeriod)
          : (await w.select(tables.pledgePeriods, eq(tables.pledgePeriods.pledgeId, pledge.id))).sort((a, b) =>
              a.period.localeCompare(b.period),
            );

      let waivedCount = 0;
      for (const p of periods) {
        if (p.period >= currentPeriod && p.status === 'unpaid') {
          await w.update(tables.pledgePeriods, p.id, { status: 'waived' });
          waivedCount++;
        }
      }

      const updated = await w.update(tables.pledges, pledge.id, {
        status: targetStatus,
        updatedAt: now,
      });
      if (!updated) throw new LedgerError('NOT_FOUND');

      await audit(w, ctx, {
        action: targetStatus === 'paused' ? 'pledge.pause' : 'pledge.cancel',
        entityType: 'pledge',
        entityId: pledge.id,
        before: { status: pledge.status },
        after: { status: targetStatus, waivedPeriodsCount: waivedCount },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return { pledge: updated, changedPeriodsCount: waivedCount };
    });

    return { ok: true, data };
  } catch (err) {
    return mapLedgerError(err);
  }
}

/** Pauses an active pledge and waives remaining current/future `unpaid` periods (`paid` / `partial` untouched). */
export async function pausePledge(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<PledgeStatusChangeResultData>> {
  return pauseOrCancelPledge(ctx, deps, rawInput, 'paused', opts);
}

/** Cancels a pledge and waives remaining current/future `unpaid` periods (`paid` / `partial` untouched). */
export async function cancelPledge(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<PledgeStatusChangeResultData>> {
  return pauseOrCancelPledge(ctx, deps, rawInput, 'cancelled', opts);
}

/**
 * Resumes a paused pledge: preserves past waived periods (strictly before current period) so
 * pause months never become arrears, un-waives current/future waived periods, and ensures current period exists.
 */
export async function resumePledge(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<PledgeStatusChangeResultData>> {
  const parsed = pledgeIdSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: zodFieldErrors(parsed.error) };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    requireCan(ctx, 'donor.manage', {}, now);
    assertWritable(ctx);

    const tdb = createTenantDb(ctx, deps);
    const data = await tdb.write(async (w): Promise<PledgeStatusChangeResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const pledge = await w.require(tables.pledges, input.pledgeId);
      if (pledge.status !== 'paused') {
        throw new LedgerError('PLEDGE_NOT_ACTIVE');
      }

      const currentPeriod = currentPeriodFor(pledge.frequency, todayDhaka(now));
      const priorPeriod = prevPeriod(currentPeriod, pledge.frequency);

      // Materialize any skipped pause months strictly before `currentPeriod` as `waived` so they never count as arrears.
      if (priorPeriod >= pledge.startPeriod) {
        await ensurePeriodsUpTo(w, pledge, priorPeriod, 'waived');
      }

      const allPeriods = await w.select(tables.pledgePeriods, eq(tables.pledgePeriods.pledgeId, pledge.id));
      let unwaivedCount = 0;
      for (const p of allPeriods) {
        if (p.period >= currentPeriod && p.status === 'waived') {
          await w.update(tables.pledgePeriods, p.id, { status: 'unpaid' });
          unwaivedCount++;
        }
      }

      const updated = await w.update(tables.pledges, pledge.id, {
        status: 'active',
        updatedAt: now,
      });
      if (!updated) throw new LedgerError('NOT_FOUND');

      await ensurePeriodsUpTo(w, updated, currentPeriod, 'unpaid');

      await audit(w, ctx, {
        action: 'pledge.resume',
        entityType: 'pledge',
        entityId: pledge.id,
        before: { status: pledge.status },
        after: { status: 'active', unwaivedPeriodsCount: unwaivedCount },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return { pledge: updated, changedPeriodsCount: unwaivedCount };
    });

    return { ok: true, data };
  } catch (err) {
    return mapLedgerError(err);
  }
}

/**
 * Records a pledge payment: runs the 9-step income posting (`postEntryTx`) AND inserts `pledge_allocations`
 * inside ONE `tdb.write(..., { ledgerWriter: true })` transaction (LEDGER_RULES §5.5, invariant I12).
 */
export async function recordPledgePayment(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<RecordPledgePaymentResultData>> {
  const parsed = recordPledgePaymentSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, code: 'INVALID_INPUT', fieldErrors: zodFieldErrors(parsed.error) };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    requireCan(ctx, 'donor.manage', {}, now);
    assertWritable(ctx);
    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });
    await verifyEntryUploads(tdb, ctx, input);

    const data = await tdb.write(async (w): Promise<RecordPledgePaymentResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const pledge = await w.require(tables.pledges, input.pledgeId);
      if (input.fundId && input.fundId !== pledge.fundId) {
        throw new LedgerError('PLEDGE_FUND_HEAD_MISMATCH', { fundId: ['mismatch'] });
      }
      if (input.headId && input.headId !== pledge.headId) {
        throw new LedgerError('PLEDGE_FUND_HEAD_MISMATCH', { headId: ['mismatch'] });
      }

      // Idempotency replay check BEFORE checking current period statuses (since call 1 may have marked them paid).
      const [existingEntry] = await w.select(
        tables.journalEntries,
        eq(tables.journalEntries.idempotencyKey, input.idempotencyKey),
      );
      if (existingEntry) {
        if (
          existingEntry.createdBy !== ctx.user.id ||
          existingEntry.actorUserId !== ctx.actor.id ||
          existingEntry.status !== 'posted' ||
          existingEntry.type !== 'income' ||
          existingEntry.fundId !== pledge.fundId ||
          existingEntry.headId !== pledge.headId ||
          existingEntry.subtypeId !== pledge.subtypeId ||
          existingEntry.donorId !== pledge.donorId ||
          existingEntry.paymentMethodId !== input.paymentMethodId ||
          existingEntry.amount !== input.amount ||
          existingEntry.memo !== (input.memo ?? null) ||
          (input.entryDate !== undefined && existingEntry.entryDate !== input.entryDate)
        ) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        if (!(await sameReceiptBookPageForReplay(w, ctx, existingEntry, input.slipNumber))) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        const existingAtts = await w.select(
          tables.attachments,
          and(eq(tables.attachments.entityType, 'journal_entry'), eq(tables.attachments.entityId, existingEntry.id)),
        );
        if (!sameAttachmentList(existingAtts, input.attachments)) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }

        const pledgePeriods = await w.select(tables.pledgePeriods, eq(tables.pledgePeriods.pledgeId, pledge.id));
        const pledgePeriodIds = new Set(pledgePeriods.map((p) => p.id));
        const existingAllocs = await w.select(
          tables.pledgeAllocations,
          eq(tables.pledgeAllocations.entryId, existingEntry.id),
        );
        if (existingAllocs.some((a) => !pledgePeriodIds.has(a.pledgePeriodId))) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        if (input.periodIds && input.periodIds.length > 0) {
          const pickedSet = new Set(input.periodIds);
          if (existingAllocs.some((a) => !pickedSet.has(a.pledgePeriodId))) {
            throw new LedgerError('IDEMPOTENCY_CONFLICT');
          }
        }

        const [receipt] = await w.select(tables.receipts, eq(tables.receipts.entryId, existingEntry.id));
        const allocatedAmount = existingAllocs.reduce((sum, a) => sum + a.amount, 0);
        return {
          entry: existingEntry,
          receipt: receipt ?? null,
          allocations: existingAllocs,
          allocatedAmount,
          extraDonationAmount: Math.max(0, existingEntry.amount - allocatedAmount),
          replay: true,
        };
      }

      const existingPeriods = (await w.select(tables.pledgePeriods, eq(tables.pledgePeriods.pledgeId, pledge.id))).sort(
        (a, b) => a.period.localeCompare(b.period),
      );
      const periodById = new Map(existingPeriods.map((p) => [p.id, p]));

      const pickedIds = input.periodIds && input.periodIds.length > 0 ? input.periodIds : null;
      if (pickedIds) {
        if (new Set(pickedIds).size !== pickedIds.length) {
          throw new LedgerError('INVALID_INPUT', { periodIds: ['duplicate'] });
        }
        for (const pid of pickedIds) {
          const p = periodById.get(pid);
          if (!p) {
            await w.require(tables.pledgePeriods, pid);
            throw new LedgerError('NOT_FOUND', { periodIds: ['invalidPeriod'] });
          }
          if (p.status === 'waived') {
            throw new LedgerError('ALLOC_PERIOD_WAIVED', { periodIds: ['waived'] });
          }
          if (p.status === 'paid') {
            throw new LedgerError('INVALID_INPUT', { periodIds: ['alreadyPaid'] });
          }
        }
      }

      if (pledge.status !== 'active') {
        throw new LedgerError('PLEDGE_NOT_ACTIVE');
      }

      const postRes = await postEntryTx(
        w,
        ctx,
        {
          type: 'income',
          fundId: pledge.fundId,
          headId: pledge.headId,
          subtypeId: pledge.subtypeId,
          paymentMethodId: input.paymentMethodId,
          amount: input.amount,
          entryDate: input.entryDate,
          donorId: pledge.donorId,
          payerName: null,
          memo: input.memo,
          slipNumber: input.slipNumber,
          idempotencyKey: input.idempotencyKey,
          attachments: input.attachments,
        },
        { ...opts, now },
      );

      let remaining = input.amount;
      const insertedAllocs: PledgeAllocationRow[] = [];

      if (pickedIds) {
        for (const pid of pickedIds) {
          if (remaining <= 0) break;
          const p = periodById.get(pid)!;
          const needed = p.dueAmount - p.paidAmount;
          if (needed <= 0) continue;
          const allocAmt = Math.min(remaining, needed);
          const alloc = await w.insert(tables.pledgeAllocations, {
            id: ulid(),
            pledgePeriodId: p.id,
            entryId: postRes.entry.id,
            amount: allocAmt,
            createdAt: now,
          });
          insertedAllocs.push(alloc);
          remaining -= allocAmt;
        }
      } else {
        const currentPeriod = currentPeriodFor(pledge.frequency, todayDhaka(now));
        const allPeriods = await ensurePeriodsUpTo(w, pledge, currentPeriod);

        // 2. FIFO: oldest `unpaid` / `partial` periods first
        const allocatable = allPeriods
          .filter((p) => p.status === 'unpaid' || p.status === 'partial')
          .sort((a, b) => a.period.localeCompare(b.period));

        for (const p of allocatable) {
          if (remaining <= 0) break;
          const needed = p.dueAmount - p.paidAmount;
          if (needed <= 0) continue;
          const allocAmt = Math.min(remaining, needed);
          const alloc = await w.insert(tables.pledgeAllocations, {
            id: ulid(),
            pledgePeriodId: p.id,
            entryId: postRes.entry.id,
            amount: allocAmt,
            createdAt: now,
          });
          insertedAllocs.push(alloc);
          remaining -= allocAmt;
        }

        // 3. Advance / overpayment: lazily create sequential future periods up to `endPeriod` (or cap)
        let maxPeriodSoFar = allPeriods.length > 0 ? allPeriods[allPeriods.length - 1]!.period : null;
        let futureCreated = 0;

        while (remaining > 0 && futureCreated < MAX_ADVANCE_PERIODS) {
          const nextP = maxPeriodSoFar === null ? pledge.startPeriod : nextPeriod(maxPeriodSoFar, pledge.frequency);
          if (pledge.endPeriod && nextP > pledge.endPeriod) break;

          const newPeriod = await w.insert(tables.pledgePeriods, {
            id: ulid(),
            pledgeId: pledge.id,
            period: nextP,
            dueAmount: pledge.amount,
            paidAmount: 0,
            status: 'unpaid',
          });

          const allocAmt = Math.min(remaining, newPeriod.dueAmount);
          const alloc = await w.insert(tables.pledgeAllocations, {
            id: ulid(),
            pledgePeriodId: newPeriod.id,
            entryId: postRes.entry.id,
            amount: allocAmt,
            createdAt: now,
          });
          insertedAllocs.push(alloc);
          remaining -= allocAmt;
          maxPeriodSoFar = nextP;
          futureCreated++;
        }
      }

      const allocatedAmount = input.amount - remaining;
      const extraDonationAmount = remaining;

      await audit(w, ctx, {
        action: 'pledge.payment',
        entityType: 'pledge',
        entityId: pledge.id,
        before: null,
        after: {
          entryId: postRes.entry.id,
          receiptNo: postRes.receipt?.receiptNo ?? null,
          totalAmount: input.amount,
          allocatedAmount,
          extraDonationAmount,
          allocationsCount: insertedAllocs.length,
          pledgePeriodIds: insertedAllocs.map((a) => a.pledgePeriodId),
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return {
        entry: postRes.entry,
        receipt: postRes.receipt,
        allocations: insertedAllocs,
        allocatedAmount,
        extraDonationAmount,
        replay: false,
      };
    });

    return { ok: true, data };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'pledge.payment',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/**
 * Loads all data needed for `/t/[slug]/pledges`: lazily ensures current periods exist for active
 * pledges (only when `ctx.writable`), and builds the 12-cell matrix (with `Intl.DateTimeFormat` month names)
 * and payment/receipt history for `year`.
 */
export async function listPledgesData(
  ctx: Ctx,
  deps: TenantDbDeps,
  opts: { year?: number; locale?: 'bn' | 'en' } = {},
  now: Date = new Date(),
): Promise<PledgesPageDataDto> {
  requireCan(ctx, 'donor.manage', {}, now);
  const tdb = createTenantDb(ctx, deps);
  const today = todayDhaka(now);
  const currentYear = Number(today.slice(0, 4));
  const year =
    typeof opts.year === 'number' && Number.isInteger(opts.year) && opts.year >= MIN_PLEDGE_YEAR && opts.year <= MAX_PLEDGE_YEAR
      ? opts.year
      : currentYear;
  const locale = opts.locale ?? 'bn';
  const currentPeriodMonthly = currentPeriodFor('monthly', today);
  const currentPeriodYearly = currentPeriodFor('yearly', today);

  // Lazy materialization up to current period when writable (only opens a write tx if gaps exist)
  if (ctx.writable) {
    const [rawPledgesPre, rawPeriodsPre] = await Promise.all([
      tdb.select(tables.pledges, eq(tables.pledges.status, 'active')),
      tdb.select(tables.pledgePeriods),
    ]);
    const periodsByPledgePre = new Map<string, Set<string>>();
    for (const pp of rawPeriodsPre) {
      let s = periodsByPledgePre.get(pp.pledgeId);
      if (!s) {
        s = new Set<string>();
        periodsByPledgePre.set(pp.pledgeId, s);
      }
      s.add(pp.period);
    }

    const pledgesNeedingPeriods = rawPledgesPre.filter((pl) => {
      const cur = pl.frequency === 'monthly' ? currentPeriodMonthly : currentPeriodYearly;
      const existingSet = periodsByPledgePre.get(pl.id) ?? new Set<string>();
      return missingPeriodsUpTo(pl, existingSet, cur).length > 0;
    });

    if (pledgesNeedingPeriods.length > 0) {
      await tdb.write(async (w) => {
        for (const pl of pledgesNeedingPeriods) {
          const cur = pl.frequency === 'monthly' ? currentPeriodMonthly : currentPeriodYearly;
          await ensurePeriodsUpTo(w, pl, cur);
        }
      });
    }
  }

  const [
    tenantMeta,
    rawPledges,
    rawPeriods,
    rawAllocations,
    rawEntries,
    rawReceipts,
    rawDonors,
    rawFunds,
    rawHeads,
    rawHeadFunds,
    rawSubtypes,
    rawPms,
    receiptBookPages,
  ] = await Promise.all([
    tdb.tenantMeta(),
    tdb.select(tables.pledges),
    tdb.select(tables.pledgePeriods),
    tdb.select(tables.pledgeAllocations),
    tdb.select(tables.journalEntries, eq(tables.journalEntries.status, 'posted')),
    tdb.select(tables.receipts),
    tdb.select(tables.donors),
    tdb.select(tables.funds),
    tdb.select(tables.heads),
    tdb.select(tables.headFunds),
    tdb.select(tables.headSubtypes),
    tdb.select(tables.paymentMethods),
    loadUserReceiptBookRanges(ctx, deps),
  ]);

  const backdateDays = readIntSetting(tenantMeta.settings, 'backdateDays', DEFAULT_BACKDATE_DAYS);
  const minDate = shiftEntryDate(today, -backdateDays);
  const monthLabels = getIntlMonthLabels(year, locale);

  const donorMap = new Map(rawDonors.map((d) => [d.id, d]));
  const fundMap = new Map(rawFunds.map((f) => [f.id, f]));
  const headMap = new Map(rawHeads.map((h) => [h.id, h]));
  const subtypeMap = new Map(rawSubtypes.map((s) => [s.id, s]));
  const entryMap = new Map(rawEntries.map((e) => [e.id, e]));
  const receiptByEntryId = new Map(rawReceipts.map((r) => [r.entryId, r]));

  const reversedTargetIds = new Set<string>();
  for (const e of rawEntries) {
    if (e.type === 'reversal' && e.reversesEntryId) {
      reversedTargetIds.add(e.reversesEntryId);
    }
  }

  const headFundMap = new Map<string, string[]>();
  for (const hf of rawHeadFunds) {
    const arr = headFundMap.get(hf.headId) ?? [];
    arr.push(hf.fundId);
    headFundMap.set(hf.headId, arr);
  }

  const periodsByPledge = new Map<string, PledgePeriodRow[]>();
  const periodById = new Map<string, PledgePeriodRow>();
  for (const pp of rawPeriods) {
    periodById.set(pp.id, pp);
    const arr = periodsByPledge.get(pp.pledgeId) ?? [];
    arr.push(pp);
    periodsByPledge.set(pp.pledgeId, arr);
  }

  // Group positive allocations by pledgeId + entryId
  const allocsByPledgeEntry = new Map<string, Map<string, { amount: number; periods: string[] }>>();
  for (const alloc of rawAllocations) {
    if (alloc.amount <= 0) continue;
    const pp = periodById.get(alloc.pledgePeriodId);
    if (!pp) continue;
    let byEntry = allocsByPledgeEntry.get(pp.pledgeId);
    if (!byEntry) {
      byEntry = new Map();
      allocsByPledgeEntry.set(pp.pledgeId, byEntry);
    }
    const cur = byEntry.get(alloc.entryId) ?? { amount: 0, periods: [] };
    cur.amount += alloc.amount;
    if (!cur.periods.includes(pp.period)) cur.periods.push(pp.period);
    byEntry.set(alloc.entryId, cur);
  }

  const statusRank = (s: PledgeStatus) => (s === 'active' ? 0 : s === 'paused' ? 1 : s === 'completed' ? 2 : 3);

  const pledges: PledgeCardDto[] = [...rawPledges]
    .sort(
      (a, b) =>
        statusRank(a.status) - statusRank(b.status) ||
        b.createdAt.getTime() - a.createdAt.getTime() ||
        b.id.localeCompare(a.id),
    )
    .map((pl) => {
      const donor = donorMap.get(pl.donorId);
      const fund = fundMap.get(pl.fundId);
      const head = headMap.get(pl.headId);
      const subtype = pl.subtypeId ? subtypeMap.get(pl.subtypeId) : undefined;
      const curPeriod = pl.frequency === 'monthly' ? currentPeriodMonthly : currentPeriodYearly;

      const plPeriods = (periodsByPledge.get(pl.id) ?? []).sort((a, b) => a.period.localeCompare(b.period));
      const byPeriodStr = new Map(plPeriods.map((p) => [p.period, p]));

      const targetPeriods =
        pl.frequency === 'monthly' ? monthLabels.map((m) => m.period) : [String(year).padStart(4, '0')];

      const cells: PledgeMatrixCellDto[] = targetPeriods.map((periodStr) => {
        const existing = byPeriodStr.get(periodStr);
        if (periodStr < pl.startPeriod || (pl.endPeriod && periodStr > pl.endPeriod)) {
          return { period: periodStr, periodId: null, dueAmount: 0, paidAmount: 0, status: 'not_yet' };
        }
        if (existing) {
          return {
            period: periodStr,
            periodId: existing.id,
            dueAmount: existing.dueAmount,
            paidAmount: existing.paidAmount,
            status: existing.status,
          };
        }
        if (pl.status === 'paused' || pl.status === 'cancelled') {
          return { period: periodStr, periodId: null, dueAmount: 0, paidAmount: 0, status: 'waived' };
        }
        if (pl.status === 'active' && periodStr <= curPeriod) {
          return { period: periodStr, periodId: null, dueAmount: pl.amount, paidAmount: 0, status: 'unpaid' };
        }
        return { period: periodStr, periodId: null, dueAmount: pl.amount, paidAmount: 0, status: 'not_yet' };
      });

      const allocatablePeriods: PledgeAllocatablePeriodDto[] = plPeriods
        .filter((p): p is PledgePeriodRow & { status: 'unpaid' | 'partial' } => p.status === 'unpaid' || p.status === 'partial')
        .map((p) => ({
          id: p.id,
          period: p.period,
          dueAmount: p.dueAmount,
          paidAmount: p.paidAmount,
          remainingAmount: Math.max(0, p.dueAmount - p.paidAmount),
          status: p.status,
        }));

      const { count: arrearsCount, amount: arrearsAmount } = getPledgeArrears(pl, plPeriods, today);
      const totalPaid = plPeriods.reduce((total, period) => total + period.paidAmount, 0);

      const pledgeEntryMap = allocsByPledgeEntry.get(pl.id) ?? new Map();
      const recentPayments: PledgePaymentHistoryDto[] = [...pledgeEntryMap.entries()]
        .map(([entryId, info]) => {
          const entry = entryMap.get(entryId);
          if (!entry) return null;
          const receipt = receiptByEntryId.get(entryId);
          const isVoided = reversedTargetIds.has(entryId) || (receipt ? receipt.voidedByEntryId !== null : false);
          return {
            entryId,
            entryDate: entry.entryDate,
            amount: entry.amount,
            allocatedAmount: info.amount,
            extraDonationAmount: Math.max(0, entry.amount - info.amount),
            receiptId: receipt?.id ?? null,
            receiptNo: receipt?.receiptNo ?? null,
            isVoided,
            canReverse:
              !isVoided &&
              can(ctx, 'entry.reverse', { createdBy: entry.createdBy, postedAt: entry.postedAt ?? undefined }, now),
            coveredPeriods: [...info.periods].sort(),
          };
        })
        .filter((x): x is PledgePaymentHistoryDto => x !== null)
        .sort((a, b) => {
          const ea = entryMap.get(a.entryId);
          const eb = entryMap.get(b.entryId);
          const ta = ea?.postedAt?.getTime() ?? ea?.createdAt.getTime() ?? 0;
          const tb = eb?.postedAt?.getTime() ?? eb?.createdAt.getTime() ?? 0;
          return tb - ta || b.entryId.localeCompare(a.entryId);
        })
        .slice(0, 10);

      return {
        id: pl.id,
        donorId: pl.donorId,
        donorCode: donor?.donorCode ?? '',
        donorName: donor?.name ?? '',
        donorNameBn: donor?.nameBn ?? null,
        donorActive: donor?.isActive ?? false,
        fundId: pl.fundId,
        fundCode: fund?.code ?? '',
        fundName: fund?.name ?? '',
        fundNameBn: fund?.nameBn ?? null,
        headId: pl.headId,
        headCode: head?.code ?? '',
        headName: head?.name ?? '',
        headNameBn: head?.nameBn ?? null,
        subtypeId: pl.subtypeId,
        subtypeName: subtype?.name ?? null,
        subtypeNameBn: subtype?.nameBn ?? null,
        frequency: pl.frequency,
        amount: pl.amount,
        startPeriod: pl.startPeriod,
        endPeriod: pl.endPeriod,
        status: pl.status,
        notes: pl.notes,
        arrearsCount,
        arrearsAmount,
        totalPaid,
        cells,
        allocatablePeriods,
        recentPayments,
      };
    });

  const donors: PledgeDonorOptionDto[] = rawDonors
    .filter((d) => d.isActive)
    .sort((a, b) => a.name.localeCompare(b.name) || a.donorCode.localeCompare(b.donorCode))
    .map((d) => ({ id: d.id, donorCode: d.donorCode, name: d.name, nameBn: d.nameBn, mobile: d.mobile }));

  const funds: PledgeFundOptionDto[] = rawFunds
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

  const heads: PledgeHeadOptionDto[] = rawHeads
    .filter((h) => h.isActive && !h.isSystem && h.kind === 'income')
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    .map((h) => ({
      id: h.id,
      code: h.code,
      name: h.name,
      nameBn: h.nameBn,
      scope: h.scope,
      allowedFundIds: h.scope === 'fund' ? (headFundMap.get(h.id) ?? []) : [],
    }));

  const subtypes: PledgeSubtypeOptionDto[] = rawSubtypes
    .filter((s) => s.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    .map((s) => ({
      id: s.id,
      headId: s.headId,
      code: s.code,
      name: s.name,
      nameBn: s.nameBn,
    }));

  const paymentMethods: PledgePaymentMethodOptionDto[] = rawPms
    .filter((pm) => pm.isActive)
    .sort((a, b) => (a.type === 'cash' ? -1 : b.type === 'cash' ? 1 : a.label.localeCompare(b.label)))
    .map((pm) => ({ id: pm.id, type: pm.type, label: pm.label }));

  return {
    year,
    currentPeriodMonthly,
    currentPeriodYearly,
    today,
    minDate,
    monthLabels,
    pledges,
    donors,
    funds,
    heads,
    subtypes,
    paymentMethods,
    receiptBookPages,
  };
}

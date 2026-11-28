import { randomBytes } from 'node:crypto';
import { and, eq, type InferSelectModel } from 'drizzle-orm';
import { z } from 'zod';
import {
  createTenantDb,
  ensureSystemGoodsUnits,
  listGoodsUnits,
  requireGoodsUnit,
  tables,
  type Ctx,
  type GoodsUnitRow,
  type TenantDbDeps,
} from '@/db/repo';
import { fiscalYear, todayDhaka } from '@/lib/date';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, can, requireCan, requireRole } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from './errors';
import {
  accountKey,
  DEFAULT_BACKDATE_DAYS,
  formatReceiptNo,
  isValidTenantR2Key,
  type JournalEntryRow,
  type LedgerDeps,
  type PostEntryOpts,
  type ReceiptRow,
} from './post';
import {
  receiveGoodsSchema,
  storeGoodsSchema,
  type AttachmentInput,
  type ReceiveGoodsInput,
} from './schemas';

export { receiveGoodsSchema, storeGoodsSchema };

const MS_PER_DAY = 86_400_000;

export type InventoryItemRow = InferSelectModel<typeof tables.inventoryItems>;
export type InventoryMovementRow = InferSelectModel<typeof tables.inventoryMovements>;

export interface ReceiveGoodsResultData {
  entry: JournalEntryRow;
  item: InventoryItemRow;
  unit: GoodsUnitRow;
  receipt: ReceiptRow;
  replay: boolean;
}

export interface StoreGoodsResultData {
  item: InventoryItemRow;
  movement: InventoryMovementRow;
}

export interface GoodsMovementDto {
  id: string;
  type: 'store' | 'sell' | 'distribute' | 'write_off';
  quantityMilli: number;
  note: string | null;
  createdAtIso: string;
}

export interface GoodsItemDto {
  id: string;
  fundId: string;
  fundCode: string;
  fundName: string;
  fundNameBn: string | null;
  headName: string;
  headNameBn: string | null;
  description: string;
  unitId: string;
  unitCode: string;
  unitName: string;
  unitNameBn: string;
  quantityMilli: number;
  remainingMilli: number;
  estimatedValue: number | null;
  bookValue: number;
  status: 'received' | 'stored' | 'partially_disposed' | 'sold' | 'distributed' | 'written_off';
  location: string | null;
  entryDate: string;
  donorName: string | null;
  donorNameBn: string | null;
  donorCode: string | null;
  payerName: string | null;
  receiptId: string | null;
  receiptNo: string | null;
  createdAtIso: string;
  movements: GoodsMovementDto[];
}

export interface GoodsPageDataDto {
  writable: boolean;
  canReceive: boolean;
  canStore: boolean;
  items: GoodsItemDto[];
  summary: {
    totalItems: number;
    valuedBookTotal: number;
    unvaluedCount: number;
    storedCount: number;
  };
}

function parseUtcDayMs(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

function readIntSetting(settings: Readonly<Record<string, unknown>>, key: string, fallback: number): number {
  const v = settings[key];
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : fallback;
}

function validateAttachments(tenantId: string, attachments: readonly AttachmentInput[]): void {
  for (const att of attachments) {
    if (!isValidTenantR2Key(tenantId, att.r2Key)) {
      throw new LedgerError('INVALID_ATTACHMENT');
    }
  }
}

function attachmentFingerprint(atts: readonly { r2Key: string; mime: string; sizeBytes: number }[]): string[] {
  return atts.map((a) => `${a.r2Key}|${a.mime}|${a.sizeBytes}`).sort();
}

function sameGoodsPayload(
  existingEntry: JournalEntryRow,
  existingItem: InventoryItemRow,
  existingAtts: readonly { r2Key: string; mime: string; sizeBytes: number }[],
  input: ReceiveGoodsInput,
): boolean {
  if (input.entryDate !== undefined && existingEntry.entryDate !== input.entryDate) return false;
  if (existingEntry.fundId !== input.fundId || existingEntry.headId !== input.headId) return false;
  if (existingEntry.subtypeId !== (input.subtypeId ?? null)) return false;
  if (existingEntry.donorId !== (input.donorId ?? null)) return false;
  const expectedPayer = input.donorId ? null : (input.payerName ?? null);
  if (existingEntry.payerName !== expectedPayer) return false;
  if (existingEntry.memo !== (input.memo ?? null)) return false;
  if (existingEntry.isInKind !== true) return false;

  if (existingItem.description !== input.description) return false;
  if (existingItem.unitId !== input.unitId) return false;
  if (existingItem.quantityMilli !== input.quantityMilli) return false;
  if (existingItem.estimatedValue !== input.estimatedValue) return false;
  if (existingItem.location !== (input.location ?? null)) return false;

  const left = attachmentFingerprint(existingAtts);
  const right = attachmentFingerprint(input.attachments);
  return left.length === right.length && left.every((val, i) => val === right[i]);
}

/**
 * Records an in-kind goods receipt (`LEDGER_RULES` §5.4, I1, I6):
 * - Valued (`estimatedValue > 0`): posts `Dr asset_inventory (F)` / `Cr income:<head> (F)` at estimated value.
 * - Unvalued memo (`estimatedValue === null`): posts `goods_receipt` with 0 lines and `amount = 0`.
 * Both valued and unvalued receipts create an `inventory_items` row, optional initial `store` movement,
 * a gapless receipt (`receipts` + `receipt_sequences`), and an `audit_logs` row in ONE `tdb.write()` tx.
 */
export async function receiveGoods(
  ctx: Ctx,
  deps: LedgerDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<ReceiveGoodsResultData>> {
  const parsed = receiveGoodsSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    assertWritable(ctx);
    requireRole(ctx, 'collector');
    validateAttachments(ctx.tenant.id, input.attachments);

    // Verify unit exists and is either global (tenant_id IS NULL) or owned by this tenant
    const unit = await requireGoodsUnit(ctx, deps, input.unitId);

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    const result = await tdb.write(async (w): Promise<ReceiveGoodsResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const today = todayDhaka(now);
      const entryDate = input.entryDate ?? today;
      const fy = fiscalYear(entryDate);

      // Authorise before idempotency lookup so an unauthorised collector cannot probe another user's key
      const assignedHeadIds =
        ctx.role === 'collector'
          ? (await w.select(tables.memberHeadScopes, eq(tables.memberHeadScopes.membershipId, ctx.membership.id))).map(
              (s) => s.headId,
            )
          : undefined;
      requireCan(ctx, 'goods.receive', { headId: input.headId, assignedHeadIds, entryDate }, now);

      // Idempotency lookup (scoped to tenant via w.select, private to creator)
      const [existing] = await w.select(
        tables.journalEntries,
        eq(tables.journalEntries.idempotencyKey, input.idempotencyKey),
      );
      if (existing) {
        if (
          existing.createdBy !== ctx.user.id ||
          existing.actorUserId !== ctx.actor.id ||
          existing.status !== 'posted' ||
          existing.type !== 'goods_receipt'
        ) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        const [existingItem] = await w.select(
          tables.inventoryItems,
          eq(tables.inventoryItems.receiptEntryId, existing.id),
        );
        const existingAtts = await w.select(
          tables.attachments,
          and(eq(tables.attachments.entityType, 'journal_entry'), eq(tables.attachments.entityId, existing.id)),
        );
        if (!existingItem || !sameGoodsPayload(existing, existingItem, existingAtts, input)) {
          throw new LedgerError('IDEMPOTENCY_CONFLICT');
        }
        const [receipt] = await w.select(tables.receipts, eq(tables.receipts.entryId, existing.id));
        if (!receipt) throw new LedgerError('IDEMPOTENCY_CONFLICT');
        return { entry: existing, item: existingItem, unit, receipt, replay: true };
      }

      // Business-date bounds & period locks
      const diffDays = (parseUtcDayMs(today) - parseUtcDayMs(entryDate)) / MS_PER_DAY;
      if (diffDays < 0) throw new LedgerError('FUTURE_DATE');
      const backdateDays =
        ctx.role === 'collector' ? 0 : readIntSetting(tenantMeta.settings, 'backdateDays', DEFAULT_BACKDATE_DAYS);
      if (diffDays > backdateDays) throw new LedgerError('BACKDATE_EXCEEDED');

      const [locked] = await w.select(tables.periodLocks, eq(tables.periodLocks.period, entryDate.slice(0, 7)));
      if (locked) throw new LedgerError('PERIOD_LOCKED');

      // Validate referenced tenant records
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

      const isValued = input.estimatedValue !== null && input.estimatedValue > 0;
      const amount = isValued ? input.estimatedValue! : 0;
      const payerName = input.donorId ? null : input.payerName;

      // Draft journal entry
      const entryId = ulid();
      await w.insert(tables.journalEntries, {
        id: entryId,
        type: 'goods_receipt',
        status: 'draft',
        entryDate,
        fiscalYear: fy,
        fundId: fund.id,
        headId: head.id,
        subtypeId: input.subtypeId,
        donorId: input.donorId,
        paymentMethodId: null,
        amount,
        isInKind: true,
        memo: input.memo,
        payerName,
        reversesEntryId: null,
        reversalReason: null,
        idempotencyKey: input.idempotencyKey,
        createdBy: ctx.user.id,
        actorUserId: ctx.actor.id,
        impersonationSessionId: null,
        postedAt: null,
        createdAt: now,
      });

      // Valued goods post 2 balanced lines; unvalued memo receipts post 0 lines (I1 exception)
      if (isValued) {
        const inventoryAcc = await w.ensureLedgerAccount({
          fundId: fund.id,
          type: 'asset_inventory',
          headId: null,
          paymentMethodId: null,
          key: accountKey(fund.id, 'asset_inventory', null, null),
          name: `${fund.code} Inventory`,
        });
        const headAcc = await w.ensureLedgerAccount({
          fundId: fund.id,
          type: 'income',
          headId: head.id,
          paymentMethodId: null,
          key: accountKey(fund.id, 'income', head.id, null),
          name: `${fund.code} ${head.name}`,
        });

        await w.insert(tables.journalLines, {
          id: ulid(),
          entryId,
          lineNo: 1,
          accountId: inventoryAcc.id,
          fundId: inventoryAcc.fundId,
          headId: inventoryAcc.headId,
          debit: amount,
          credit: 0,
          memo: null,
        });
        await w.insert(tables.journalLines, {
          id: ulid(),
          entryId,
          lineNo: 2,
          accountId: headAcc.id,
          fundId: headAcc.fundId,
          headId: headAcc.headId,
          debit: 0,
          credit: amount,
          memo: null,
        });
      }

      const posted = await w.update(tables.journalEntries, entryId, { status: 'posted', postedAt: now });
      if (!posted) throw new Error('posted goods receipt entry missing after update');

      for (const att of input.attachments) {
        await w.insert(tables.attachments, {
          id: ulid(),
          entityType: 'journal_entry',
          entityId: posted.id,
          r2Key: att.r2Key,
          mime: att.mime,
          sizeBytes: att.sizeBytes,
          width: att.width ?? null,
          height: att.height ?? null,
          uploadedBy: ctx.actor.id,
          createdAt: now,
        });
      }

      const initialStatus = input.location ? 'stored' : 'received';
      const item = await w.insert(tables.inventoryItems, {
        id: ulid(),
        fundId: fund.id,
        receiptEntryId: posted.id,
        donorId: input.donorId,
        description: input.description,
        unitId: unit.id,
        quantityMilli: input.quantityMilli,
        remainingMilli: input.quantityMilli,
        estimatedValue: input.estimatedValue,
        bookValue: amount,
        status: initialStatus,
        location: input.location,
        createdAt: now,
        updatedAt: now,
      });

      if (input.location) {
        await w.insert(tables.inventoryMovements, {
          id: ulid(),
          itemId: item.id,
          type: 'store',
          quantityMilli: input.quantityMilli,
          bookValueOut: 0,
          proceeds: 0,
          entryId: null,
          note: input.location,
          createdBy: ctx.user.id,
          createdAt: now,
        });
      }

      const seq = await w.nextReceiptSeq(fy);
      const receiptNo = formatReceiptNo(tenantMeta.receiptPrefix, fy, seq);
      const shareToken = randomBytes(24).toString('base64url');
      const receipt = await w.insert(tables.receipts, {
        id: ulid(),
        entryId: posted.id,
        year: fy,
        seq,
        receiptNo,
        donorId: input.donorId,
        shareToken,
        pdfKey: null,
        voidedByEntryId: null,
        issuedAt: now,
      });

      await audit(w, ctx, {
        action: 'goods.receive',
        entityType: 'inventory_item',
        entityId: item.id,
        before: null,
        after: {
          entryId: posted.id,
          receiptNo: receipt.receiptNo,
          entryDate: posted.entryDate,
          fundId: posted.fundId,
          headId: posted.headId,
          subtypeId: posted.subtypeId,
          donorId: posted.donorId,
          description: item.description,
          unitId: item.unitId,
          unitCode: unit.code,
          quantityMilli: item.quantityMilli,
          estimatedValue: item.estimatedValue,
          bookValue: item.bookValue,
          status: item.status,
          location: item.location,
          idempotencyKey: posted.idempotencyKey,
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return { entry: posted, item, unit, receipt, replay: false };
    });

    return { ok: true, data: result };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'goods.receive',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/**
 * Records a storage location movement (`inventory_movements(type='store')`) for an existing
 * inventory item and sets `status = 'stored'` (preserving `'partially_disposed'` if already partially disposed).
 * Restricted to `inst_admin` and `cashier` (`goods.dispose` in `MATRIX`).
 */
export async function storeGoodsItem(
  ctx: Ctx,
  deps: LedgerDeps,
  rawInput: unknown,
  opts: PostEntryOpts = {},
): Promise<ActionResult<StoreGoodsResultData>> {
  const parsed = storeGoodsSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    assertWritable(ctx);
    requireCan(ctx, 'goods.dispose', {}, now);

    const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });

    const result = await tdb.write(async (w): Promise<StoreGoodsResultData> => {
      const tenantMeta = await w.tenantMeta();
      if (tenantMeta.status !== 'active') throw new LedgerError('TENANT_SUSPENDED');

      const item = await w.require(tables.inventoryItems, input.itemId);
      if (
        item.remainingMilli <= 0 ||
        item.status === 'sold' ||
        item.status === 'distributed' ||
        item.status === 'written_off'
      ) {
        throw new LedgerError('INVALID_INPUT');
      }

      const nextStatus = item.status === 'partially_disposed' ? 'partially_disposed' : 'stored';

      const movement = await w.insert(tables.inventoryMovements, {
        id: ulid(),
        itemId: item.id,
        type: 'store',
        quantityMilli: item.remainingMilli,
        bookValueOut: 0,
        proceeds: 0,
        entryId: null,
        note: input.note ?? input.location,
        createdBy: ctx.user.id,
        createdAt: now,
      });

      const updated = await w.update(tables.inventoryItems, item.id, {
        status: nextStatus,
        location: input.location,
        updatedAt: now,
      });
      if (!updated) throw new Error('inventory item missing after update');

      await audit(w, ctx, {
        action: 'goods.store',
        entityType: 'inventory_item',
        entityId: item.id,
        before: { status: item.status, location: item.location },
        after: {
          status: updated.status,
          location: updated.location,
          movementId: movement.id,
          note: movement.note,
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return { item: updated, movement };
    });

    return { ok: true, data: result };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'goods.store',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        actorUserId: ctx.actor.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/**
 * Loads the tenant-scoped goods register for `/t/[slug]/goods`.
 * Collectors see only items from goods receipts they recorded; cashiers and admins see all tenant items.
 */
export async function listGoodsPageData(
  ctx: Ctx,
  deps: TenantDbDeps,
  now: Date = new Date(),
): Promise<GoodsPageDataDto> {
  await ensureSystemGoodsUnits(deps.db);
  const tdb = createTenantDb(ctx, deps);
  const isCollector = ctx.role === 'collector';

  const [rawItems, rawMovements, rawFunds, rawHeads, rawDonors, rawEntries, rawReceipts, units, scopes] =
    await Promise.all([
      tdb.select(tables.inventoryItems),
      tdb.select(tables.inventoryMovements),
      tdb.select(tables.funds),
      tdb.select(tables.heads),
      tdb.select(tables.donors),
      tdb.select(tables.journalEntries, eq(tables.journalEntries.type, 'goods_receipt')),
      tdb.select(tables.receipts),
      listGoodsUnits(ctx, deps),
      isCollector
        ? tdb.select(tables.memberHeadScopes, eq(tables.memberHeadScopes.membershipId, ctx.membership.id))
        : Promise.resolve([]),
    ]);

  const fundMap = new Map(rawFunds.map((f) => [f.id, f]));
  const headMap = new Map(rawHeads.map((h) => [h.id, h]));
  const donorMap = new Map(rawDonors.map((d) => [d.id, d]));
  const entryMap = new Map(rawEntries.map((e) => [e.id, e]));
  const receiptByEntryMap = new Map(rawReceipts.map((r) => [r.entryId, r]));
  const unitMap = new Map(units.map((u) => [u.id, u]));

  const movementsByItem = new Map<string, GoodsMovementDto[]>();
  for (const mv of [...rawMovements].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())) {
    const arr = movementsByItem.get(mv.itemId) ?? [];
    arr.push({
      id: mv.id,
      type: mv.type,
      quantityMilli: mv.quantityMilli,
      note: mv.note,
      createdAtIso: mv.createdAt.toISOString(),
    });
    movementsByItem.set(mv.itemId, arr);
  }

  const scopedItems = rawItems.filter((item) => {
    if (!isCollector) return true;
    const entry = entryMap.get(item.receiptEntryId);
    return entry?.createdBy === ctx.user.id;
  });

  const sortedItems = [...scopedItems].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
  );

  let valuedBookTotal = 0;
  let unvaluedCount = 0;
  let storedCount = 0;

  const items: GoodsItemDto[] = sortedItems.map((item) => {
    const fund = fundMap.get(item.fundId);
    const entry = entryMap.get(item.receiptEntryId);
    const head = entry?.headId ? headMap.get(entry.headId) : undefined;
    const donor = item.donorId ? donorMap.get(item.donorId) : undefined;
    const receipt = receiptByEntryMap.get(item.receiptEntryId);
    const unit = unitMap.get(item.unitId);

    valuedBookTotal += item.bookValue;
    if (item.estimatedValue === null) unvaluedCount += 1;
    if (item.status === 'stored') storedCount += 1;

    return {
      id: item.id,
      fundId: item.fundId,
      fundCode: fund?.code ?? '',
      fundName: fund?.name ?? '',
      fundNameBn: fund?.nameBn ?? null,
      headName: head?.name ?? '',
      headNameBn: head?.nameBn ?? null,
      description: item.description,
      unitId: item.unitId,
      unitCode: unit?.code ?? '',
      unitName: unit?.name ?? '',
      unitNameBn: unit?.nameBn ?? '',
      quantityMilli: item.quantityMilli,
      remainingMilli: item.remainingMilli,
      estimatedValue: item.estimatedValue,
      bookValue: item.bookValue,
      status: item.status,
      location: item.location,
      entryDate: entry?.entryDate ?? '',
      donorName: donor?.name ?? null,
      donorNameBn: donor?.nameBn ?? null,
      donorCode: donor?.donorCode ?? null,
      payerName: entry?.payerName ?? null,
      receiptId: receipt?.id ?? null,
      receiptNo: receipt?.receiptNo ?? null,
      createdAtIso: item.createdAt.toISOString(),
      movements: movementsByItem.get(item.id) ?? [],
    };
  });

  const canReceive = ctx.writable && (isCollector ? scopes.length > 0 : can(ctx, 'goods.receive', {}, now));
  const canStore = ctx.writable && can(ctx, 'goods.dispose', {}, now);

  return {
    writable: ctx.writable,
    canReceive,
    canStore,
    items,
    summary: {
      totalItems: items.length,
      valuedBookTotal,
      unvaluedCount,
      storedCount,
    },
  };
}

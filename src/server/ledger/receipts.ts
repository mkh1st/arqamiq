import { randomBytes } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type Db, type TenantDbDeps } from '@/db/repo';
import * as schema from '@/db/schema';
import { displayName } from '@/lib/display-name';
import { institutionLogoUrl } from '@/lib/institution-logo';
import { audit } from '@/server/audit';
import { assertWritable, can, requireCan } from '@/server/auth/rbac';
import { buildBanglaQrDisplays, type BanglaQrDisplayDto } from '@/server/payments/banglaqr';
import { LedgerError } from './errors';

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * Minimal, read-only public DTO for `/[locale]/receipt/[token]`.
 * Deliberately excludes internal ULIDs (`id`, `tenantId`, `entryId`, `donorId`, `voidedByEntryId`),
 * donor mobile/address, staff `memo`, and collector contact details.
 */
export interface PublicReceiptGoodsDto {
  description: string;
  quantityMilli: number;
  unitName: string;
  unitNameBn: string;
  unitCode: string;
  isValued: boolean;
}

export interface PublicReceiptDto {
  institutionLogoSrc?: string;
  shareToken: string;
  receiptNo: string;
  entryDate: string;
  issuedAtIso: string;
  type: 'income' | 'goods_receipt' | 'loan_receive' | 'loan_collect' | 'reversal' | string;
  amount: number;
  isInKind: boolean;
  isVoided: boolean;
  institutionName: string;
  institutionNameBn: string | null;
  institutionAddress: string;
  fundName: string;
  fundNameBn: string | null;
  headName: string;
  headNameBn: string | null;
  subtypeName: string | null;
  subtypeNameBn: string | null;
  paymentMethodLabel: string | null;
  payerName: string | null;
  donorName: string | null;
  donorCode: string | null;
  partyName?: string | null;
  partyNameBn?: string | null;
  collectorName: string;
  pledgePeriods?: string[];
  extraDonationAmount?: number;
  goods: PublicReceiptGoodsDto | null;
  banglaQr?: BanglaQrDisplayDto | null;
}

/** Authenticated staff DTO adds internal receipt/entry IDs, donor mobile, and staff memo for `/t/[slug]/receipts/[id]`. */
export interface TenantReceiptDto extends PublicReceiptDto {
  slipNumber: string | null;
  receiptBookNumber: string | null;
  imageAttachmentId: string | null;
  otherAttachmentIds: string[];
  receiptId: string;
  entryId: string;
  memo: string | null;
  donorMobile: string | null;
  canReverse: boolean;
}

async function hydrateReceiptRow(
  db: Db,
  receipt: typeof schema.receipts.$inferSelect,
): Promise<{
  dto: PublicReceiptDto;
  entryId: string;
  createdBy: string;
  postedAt: Date | null;
  slipNumber: string | null;
  receiptBookNumber: string | null;
  memo: string | null;
  donorMobile: string | null;
} | null> {
  const [entry] = await db
    .select()
    .from(schema.journalEntries)
    .where(and(eq(schema.journalEntries.id, receipt.entryId), eq(schema.journalEntries.tenantId, receipt.tenantId)))
    .limit(1);
  if (!entry) return null;

  const [[tenant], fundRows, headRows, subtypeRows, pmRows, donorRows, [collector], allocRows, goodsRows, loanPartyRows, banglaQrRows, bookRows] = await Promise.all([
    db
      .select({ name: schema.tenants.name, nameBn: schema.tenants.nameBn, address: schema.tenants.address, defaultLocale: schema.tenants.defaultLocale, slug: schema.tenants.slug, logoKey: schema.tenants.logoKey })
      .from(schema.tenants)
      .where(eq(schema.tenants.id, receipt.tenantId))
      .limit(1),
    entry.fundId
      ? db
          .select({ name: schema.funds.name, nameBn: schema.funds.nameBn })
          .from(schema.funds)
          .where(and(eq(schema.funds.id, entry.fundId), eq(schema.funds.tenantId, receipt.tenantId)))
          .limit(1)
      : Promise.resolve([]),
    entry.headId
      ? db
          .select({ name: schema.heads.name, nameBn: schema.heads.nameBn })
          .from(schema.heads)
          .where(and(eq(schema.heads.id, entry.headId), eq(schema.heads.tenantId, receipt.tenantId)))
          .limit(1)
      : Promise.resolve([]),
    entry.subtypeId
      ? db
          .select({ name: schema.headSubtypes.name, nameBn: schema.headSubtypes.nameBn })
          .from(schema.headSubtypes)
          .where(and(eq(schema.headSubtypes.id, entry.subtypeId), eq(schema.headSubtypes.tenantId, receipt.tenantId)))
          .limit(1)
      : Promise.resolve([]),
    entry.paymentMethodId
      ? db
          .select({ label: schema.paymentMethods.label })
          .from(schema.paymentMethods)
          .where(and(eq(schema.paymentMethods.id, entry.paymentMethodId), eq(schema.paymentMethods.tenantId, receipt.tenantId)))
          .limit(1)
      : Promise.resolve([]),
    receipt.donorId
      ? db
          .select({ name: schema.donors.name, donorCode: schema.donors.donorCode, mobile: schema.donors.mobile })
          .from(schema.donors)
          .where(and(eq(schema.donors.id, receipt.donorId), eq(schema.donors.tenantId, receipt.tenantId)))
          .limit(1)
      : Promise.resolve([]),
    db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, entry.createdBy)).limit(1),
    db
      .select({ period: schema.pledgePeriods.period, amount: schema.pledgeAllocations.amount })
      .from(schema.pledgeAllocations)
      .innerJoin(schema.pledgePeriods, eq(schema.pledgePeriods.id, schema.pledgeAllocations.pledgePeriodId))
      .where(and(eq(schema.pledgeAllocations.entryId, entry.id), eq(schema.pledgeAllocations.tenantId, receipt.tenantId))),
    entry.type === 'goods_receipt'
      ? db
          .select({
            description: schema.inventoryItems.description,
            quantityMilli: schema.inventoryItems.quantityMilli,
            estimatedValue: schema.inventoryItems.estimatedValue,
            unitName: schema.goodsUnits.name,
            unitNameBn: schema.goodsUnits.nameBn,
            unitCode: schema.goodsUnits.code,
          })
          .from(schema.inventoryItems)
          .innerJoin(schema.goodsUnits, eq(schema.goodsUnits.id, schema.inventoryItems.unitId))
          .where(and(eq(schema.inventoryItems.receiptEntryId, entry.id), eq(schema.inventoryItems.tenantId, receipt.tenantId)))
          .limit(1)
      : Promise.resolve([]),
    entry.type === 'loan_receive'
      ? db
          .select({ name: schema.parties.name, nameBn: schema.parties.nameBn })
          .from(schema.loans)
          .innerJoin(schema.parties, eq(schema.parties.id, schema.loans.partyId))
          .where(and(eq(schema.loans.openEntryId, entry.id), eq(schema.loans.tenantId, receipt.tenantId)))
          .limit(1)
      : entry.type === 'loan_collect'
        ? db
            .select({ name: schema.parties.name, nameBn: schema.parties.nameBn })
            .from(schema.loanPayments)
            .innerJoin(schema.loans, eq(schema.loans.id, schema.loanPayments.loanId))
            .innerJoin(schema.parties, eq(schema.parties.id, schema.loans.partyId))
            .where(and(eq(schema.loanPayments.entryId, entry.id), eq(schema.loanPayments.tenantId, receipt.tenantId)))
            .limit(1)
        : Promise.resolve([]),
    entry.type === 'income' && receipt.voidedByEntryId === null
      ? db
          .select({
            id: schema.paymentMethods.id,
            type: schema.paymentMethods.type,
            label: schema.paymentMethods.label,
            accountNumber: schema.paymentMethods.accountNumber,
            isActive: schema.paymentMethods.isActive,
          })
          .from(schema.paymentMethods)
          .where(
            and(
              eq(schema.paymentMethods.tenantId, receipt.tenantId),
              eq(schema.paymentMethods.type, 'bangla_qr'),
              eq(schema.paymentMethods.isActive, true),
            ),
          )
      : Promise.resolve([]),
    entry.receiptBookId
      ? db.select({ bookNumber: schema.receiptBooks.bookNumber, page: sql<number | null>`NULL` })
          .from(schema.receiptBooks)
          .where(and(eq(schema.receiptBooks.id, entry.receiptBookId), eq(schema.receiptBooks.tenantId, receipt.tenantId)))
          .limit(1)
      : db.select({ bookNumber: schema.receiptBooks.bookNumber, page: schema.receiptBookLinks.page })
          .from(schema.receiptBookLinks)
          .innerJoin(schema.receiptBooks, and(eq(schema.receiptBooks.id, schema.receiptBookLinks.bookId),
            eq(schema.receiptBooks.tenantId, schema.receiptBookLinks.tenantId)))
          .where(and(eq(schema.receiptBookLinks.entryId, entry.id), eq(schema.receiptBookLinks.tenantId, receipt.tenantId)))
          .limit(1),
  ]);

  if (!tenant) return null;
  const fund = fundRows[0];
  const head = headRows[0];
  const subtype = subtypeRows[0];
  const pm = pmRows[0];
  const donor = donorRows[0];
  const goodsRow = goodsRows[0];
  const loanPartyRow = loanPartyRows[0];
  const bookRow = bookRows[0];
  const banglaQr =
    banglaQrRows.length > 0
      ? buildBanglaQrDisplays(
          banglaQrRows,
          displayName({ name: tenant.name, nameBn: tenant.nameBn }, tenant.defaultLocale),
        )[0] ?? null
      : null;

  const positiveAllocs = allocRows.filter((a) => a.amount > 0);
  const pledgePeriods = positiveAllocs.length > 0 ? [...new Set(positiveAllocs.map((a) => a.period))].sort() : undefined;
  const allocatedTotal = positiveAllocs.reduce((sum, a) => sum + a.amount, 0);
  const extraDonationAmount =
    positiveAllocs.length > 0 && entry.amount > allocatedTotal ? entry.amount - allocatedTotal : undefined;

  const dto: PublicReceiptDto = {
    shareToken: receipt.shareToken,
    receiptNo: receipt.receiptNo,
    entryDate: entry.entryDate,
    issuedAtIso: receipt.issuedAt.toISOString(),
    type: entry.type,
    amount: entry.amount,
    isInKind: entry.isInKind,
    isVoided: receipt.voidedByEntryId !== null,
    institutionName: tenant.name,
    ...(tenant.logoKey && { institutionLogoSrc: institutionLogoUrl(tenant.slug) }),
    institutionNameBn: tenant.nameBn,
    institutionAddress: tenant.address,
    fundName: fund?.name ?? '',
    fundNameBn: fund?.nameBn ?? null,
    headName: head?.name ?? '',
    headNameBn: head?.nameBn ?? null,
    subtypeName: subtype?.name ?? null,
    subtypeNameBn: subtype?.nameBn ?? null,
    paymentMethodLabel: pm?.label ?? null,
    payerName: entry.payerName,
    donorName: donor?.name ?? null,
    donorCode: donor?.donorCode ?? null,
    ...(loanPartyRow ? { partyName: loanPartyRow.name, partyNameBn: loanPartyRow.nameBn } : {}),
    collectorName: collector?.name ?? '',
    ...(pledgePeriods ? { pledgePeriods } : {}),
    ...(extraDonationAmount !== undefined ? { extraDonationAmount } : {}),
    goods: goodsRow
      ? {
          description: goodsRow.description,
          quantityMilli: goodsRow.quantityMilli,
          unitName: goodsRow.unitName,
          unitNameBn: goodsRow.unitNameBn,
          unitCode: goodsRow.unitCode,
          isValued: goodsRow.estimatedValue !== null && goodsRow.estimatedValue > 0,
        }
      : null,
    ...(banglaQr ? { banglaQr } : {}),
  };

  return {
    dto,
    entryId: entry.id,
    createdBy: entry.createdBy,
    postedAt: entry.postedAt,
    memo: entry.memo,
    slipNumber: bookRow?.page != null ? String(bookRow.page) : entry.slipNumber,
    receiptBookNumber: bookRow?.bookNumber ?? null,
    donorMobile: donor?.mobile ?? null,
  };
}

/** Public verification lookup by unguessable `share_token`. Returns `null` for malformed or unknown tokens. */
export async function getPublicReceiptByToken(db: Db, shareToken: string): Promise<PublicReceiptDto | null> {
  if (!SHARE_TOKEN_RE.test(shareToken)) return null;
  const [receipt] = await db
    .select()
    .from(schema.receipts)
    .where(eq(schema.receipts.shareToken, shareToken))
    .limit(1);
  if (!receipt) return null;
  const res = await hydrateReceiptRow(db, receipt);
  return res?.dto ?? null;
}

/**
 * Authenticated tenant lookup for `/t/[slug]/receipts/[id]`.
 * Enforces tenant isolation (`tenantDb`) AND `receipt.share` RBAC (collector sees only own receipts).
 */
export async function getTenantReceiptById(
  ctx: Ctx,
  deps: TenantDbDeps,
  receiptId: string,
  now: Date = new Date(),
): Promise<TenantReceiptDto | null> {
  const tdb = createTenantDb(ctx, deps);
  const receipt = await tdb.get(tables.receipts, receiptId);
  if (!receipt) return null;
  const res = await hydrateReceiptRow(deps.db, receipt);
  if (!res) return null;

  if (!can(ctx, 'receipt.share', { createdBy: res.createdBy }, now)) {
    throw new LedgerError('FORBIDDEN');
  }

  const attachments = await tdb.select(tables.attachments, and(
    eq(tables.attachments.entityType, 'journal_entry'),
    eq(tables.attachments.entityId, res.entryId),
  ));
  const images = attachments.filter((attachment) => attachment.mime.startsWith('image/'));
  const imageAttachmentId = images.length === 1 ? images[0]!.id : null;

  return {
    ...res.dto,
    receiptId: receipt.id,
    entryId: res.entryId,
    memo: res.memo,
    slipNumber: res.slipNumber,
    receiptBookNumber: res.receiptBookNumber,
    imageAttachmentId,
    otherAttachmentIds: attachments.filter((attachment) => attachment.id !== imageAttachmentId).map(({ id }) => id),
    donorMobile: res.donorMobile,
    canReverse: !res.dto.isVoided && can(ctx, 'entry.reverse', { createdBy: res.createdBy, postedAt: res.postedAt ?? undefined }, now),
  };
}

const rotateShareTokenInputSchema = z.object({
  receiptId: z.string().trim().min(1).max(64),
});

export interface RotateReceiptShareTokenData {
  receiptId: string;
  receiptNo: string;
  shareToken: string;
}

/**
 * Rotates a receipt's public `share_token` so any previously shared `/receipt/[token]` URL returns 404 (CR08).
 * Immutable receipt identity (`receipt_no`, `entry_id`, `year`, `seq`) and void state are preserved.
 */
export async function rotateReceiptShareToken(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta?: { ipAddress?: string | null; userAgent?: string | null },
): Promise<RotateReceiptShareTokenData> {
  requireCan(ctx, 'receipt.rotate_link');
  assertWritable(ctx);

  const parsed = rotateShareTokenInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new LedgerError('INVALID_INPUT');

  const tdb = createTenantDb(ctx, deps, { ledgerWriter: true });
  return tdb.write(async (w) => {
    const existing = await w.require(tables.receipts, parsed.data.receiptId);
    const nextToken = randomBytes(24).toString('base64url');
    await w.update(tables.receipts, existing.id, { shareToken: nextToken, pdfKey: null });

    // Never log old or new shareToken in audit rows.
    await audit(w, ctx, {
      action: 'receipt.share_token_rotated',
      entityType: 'receipt',
      entityId: existing.id,
      before: null,
      after: { receiptNo: existing.receiptNo, rotated: true },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return {
      receiptId: existing.id,
      receiptNo: existing.receiptNo,
      shareToken: nextToken,
    };
  });
}

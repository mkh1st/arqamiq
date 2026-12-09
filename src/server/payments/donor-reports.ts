import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { normalizeDigits } from '@/lib/money';
import { audit } from '@/server/audit';
import { assertWritable, can, requireCan } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from '@/server/ledger/errors';
import { postEntryTx } from '@/server/ledger/post';
import { entryDateSchema, poishaAmountSchema } from '@/server/ledger/schemas';

export const donorPaymentReportSchema = z.object({
  paymentMethodId: z.string().min(1).max(64),
  reference: z.string().trim().min(1).max(120)
    .transform((value) => normalizeDigits(value).toUpperCase().replace(/\s+/g, ' '))
    .pipe(z.string().max(120)),
  amount: poishaAmountSchema,
  note: z.string().trim().max(500).optional().transform((value) => value || null),
});

const id = z.string().min(1).max(64);
const reviewSchema = z.discriminatedUnion('decision', [
  z.object({ id, decision: z.literal('reject') }),
  z.object({ id, decision: z.literal('accept'), verified: z.literal(true), fundId: id, headId: id, subtypeId: id.nullable().optional(), entryDate: entryDateSchema.optional() }),
]);

export type DonorPaymentReview = z.input<typeof reviewSchema>;

export async function listPendingDonorPaymentReports(ctx: Ctx, deps: TenantDbDeps) {
  if (!can(ctx, 'donor.manage')) return [];
  requireCan(ctx, 'donor.manage');
  const tdb = createTenantDb(ctx, deps);
  const reports = (await tdb.select(tables.donorPaymentReports, eq(tables.donorPaymentReports.status, 'pending')))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  if (reports.length === 0) return [];
  const [donors, methods] = await Promise.all([
    tdb.select(tables.donors, inArray(tables.donors.id, [...new Set(reports.map((report) => report.donorId))])),
    tdb.select(tables.paymentMethods),
  ]);
  const donorNames = new Map(donors.map((donor) => [donor.id, donor.name]));
  const methodLabels = new Map(methods.map((method) => [method.id, method.label]));
  return reports.map((report) => ({
    id: report.id, amount: report.amount, reference: report.reference, note: report.note,
    donorName: donorNames.get(report.donorId), methodLabel: methodLabels.get(report.paymentMethodId),
  }));
}

export async function reviewDonorPaymentReport(
  ctx: Ctx,
  deps: TenantDbDeps,
  raw: unknown,
  now = new Date(),
): Promise<ActionResult<{ status: 'accepted' | 'rejected'; entryId: string | null }>> {
  const parsed = reviewSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: 'INVALID_INPUT' };
  const input = parsed.data;
  try {
    requireCan(ctx, 'donor.manage');
    assertWritable(ctx);
    const data = await createTenantDb(ctx, deps, { ledgerWriter: true }).write(async (w) => {
      if ((await w.tenantMeta()).status !== 'active') throw new LedgerError('TENANT_SUSPENDED');
      const report = await w.require(tables.donorPaymentReports, input.id);
      if (report.status !== 'pending') {
        if (report.status === 'rejected' && input.decision === 'reject') return { status: 'rejected' as const, entryId: null };
        if (report.status !== 'accepted' || input.decision !== 'accept' || !report.intentId) throw new LedgerError('ALREADY_RECONCILED');
        const intent = await w.require(tables.paymentIntents, report.intentId);
        if (intent.fundId !== input.fundId || intent.headId !== input.headId || intent.subtypeId !== (input.subtypeId ?? null)) {
          throw new LedgerError('ALREADY_RECONCILED');
        }
        return { status: 'accepted' as const, entryId: intent.entryId };
      }

      let entryId: string | null = null;
      let intentId: string | null = null;
      const status = input.decision === 'accept' ? 'accepted' : 'rejected';
      if (input.decision === 'accept') {
        const method = await w.require(tables.paymentMethods, report.paymentMethodId);
        if (method.type !== 'bank' && method.type !== 'bkash') throw new LedgerError('INVALID_INPUT');
        const [duplicate] = await w.select(tables.paymentIntents, and(
          eq(tables.paymentIntents.provider, method.type),
          eq(tables.paymentIntents.providerTxnId, report.reference),
        ));
        if (duplicate) throw new LedgerError('PAYMENT_DUPLICATE_TXN');

        const posted = await postEntryTx(w, ctx, {
          type: 'income', amount: report.amount, paymentMethodId: method.id,
          fundId: input.fundId, headId: input.headId, subtypeId: input.subtypeId ?? null,
          donorId: report.donorId, entryDate: input.entryDate, idempotencyKey: `pi:${report.id}`, attachments: [],
          memo: null, payerName: null,
        }, { now });
        entryId = posted.entry.id;
        const intent = await w.insert(tables.paymentIntents, {
          id: report.id, paymentMethodId: method.id, provider: method.type,
          providerTxnId: report.reference, amount: report.amount, fundId: input.fundId,
          headId: input.headId, subtypeId: input.subtypeId, donorId: report.donorId,
          status: 'reconciled', entryId, reconciledBy: ctx.user.id, createdAt: report.createdAt, updatedAt: now,
          rawPayload: { reference: report.reference, note: report.note },
        });
        intentId = intent.id;
      }
      await w.update(tables.donorPaymentReports, report.id, { status, intentId, reviewedBy: ctx.user.id, reviewedAt: now });
      await audit(w, ctx, {
        action: `donor_payment.${status}`, entityType: 'donor_payment_report', entityId: report.id,
        before: { status: 'pending' }, after: { status, entryId, intentId },
      });
      return { status, entryId } as const;
    });
    return { ok: true, data };
  } catch (err) {
    return mapLedgerError(err);
  }
}

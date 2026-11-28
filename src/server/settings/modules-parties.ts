import { z, type ZodError } from 'zod';
import { createTenantDb, tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { normalizeBdMobile } from '@/lib/mobile';
import { trimText } from '@/lib/text';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { assertWritable, requireCan } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult, type LedgerErrorCode } from '@/server/ledger/errors';
import { MODULE_KEYS, resolveTenantModules, type TenantModules } from '@/server/tenants/presets';
import type { AuditRequestMeta } from './service';

export type PartyType = typeof tables.parties.$inferSelect.type;

export interface PartyDto {
  id: string;
  type: PartyType;
  name: string;
  nameBn: string | null;
  mobile: string | null;
  address: string | null;
  notes: string | null;
  isActive: boolean;
}

export interface ModulesAndPartiesDto {
  writable: boolean;
  modules: TenantModules;
  parties: PartyDto[];
}

const requiredId = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1, 'required')
  .refine((v) => v.length <= 64, 'tooLong');

const requiredName = z
  .string()
  .transform(trimText)
  .refine((v) => v.length >= 1, 'required')
  .refine((v) => v.length <= 120, 'tooLong');

const optionalText = (max: number) =>
  z
    .string()
    .transform((v) => {
      const t = trimText(v);
      return t.length === 0 ? null : t;
    })
    .refine((v) => v === null || v.length <= max, 'tooLong')
    .nullish()
    .transform((v) => v ?? null);

const optionalBdMobile = z
  .string()
  .nullish()
  .transform((raw, ctx): string | null => {
    if (raw === null || raw === undefined) return null;
    const t = trimText(raw);
    if (t.length === 0) return null;
    const normalized = normalizeBdMobile(t);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: 'invalidMobile' });
      return null;
    }
    return normalized;
  });

export const partyTypeSchema = z.enum(['person', 'bank', 'org']);

export const updateModulesSchema = z.object({
  donors: z.boolean(),
  pledges: z.boolean(),
  goods: z.boolean(),
  loans: z.boolean(),
  transfers: z.boolean(),
  online_pay: z.boolean(),
});

export const createPartySchema = z.object({
  type: partyTypeSchema,
  name: requiredName,
  nameBn: optionalText(120),
  mobile: optionalBdMobile,
  address: optionalText(300),
  notes: optionalText(500),
});

export const updatePartySchema = z.object({
  id: requiredId,
  type: partyTypeSchema,
  name: requiredName,
  nameBn: optionalText(120),
  mobile: optionalBdMobile,
  address: optionalText(300),
  notes: optionalText(500),
});

export const togglePartyActiveSchema = z.object({
  id: requiredId,
  isActive: z.boolean(),
});

function zodFieldErrors(err: ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '_root';
    out[key] = out[key] ?? [];
    out[key]!.push(issue.message);
  }
  return out;
}

function parseOrThrow<T>(
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: ZodError } },
  input: unknown,
): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new LedgerError('INVALID_INPUT', zodFieldErrors(parsed.error));
  return parsed.data;
}

type PartyRow = typeof tables.parties.$inferSelect;

const toPartyDto = (row: PartyRow): PartyDto => ({
  id: row.id,
  type: row.type,
  name: row.name,
  nameBn: row.nameBn,
  mobile: row.mobile,
  address: row.address,
  notes: row.notes,
  isActive: row.isActive,
});

const partyAudit = (row: PartyRow) => ({
  id: row.id,
  type: row.type,
  name: row.name,
  nameBn: row.nameBn,
  mobile: row.mobile,
  address: row.address,
  notes: row.notes,
  isActive: row.isActive,
});

function sortParties(list: PartyDto[]): PartyDto[] {
  return [...list].sort(
    (a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name),
  );
}

function pickModules(input: Record<string, boolean>): TenantModules {
  return {
    donors: Boolean(input.donors),
    pledges: Boolean(input.pledges),
    goods: Boolean(input.goods),
    loans: Boolean(input.loans),
    transfers: Boolean(input.transfers),
    online_pay: Boolean(input.online_pay),
  };
}

/** Loads active module flags and tenant parties directory for Settings → Modules & Parties. */
export async function getModulesAndPartiesData(
  ctx: Ctx,
  deps: TenantDbDeps,
): Promise<ModulesAndPartiesDto> {
  requireCan(ctx, 'fund.manage');
  const tdb = createTenantDb(ctx, deps);
  const [meta, rawParties] = await Promise.all([tdb.tenantMeta(), tdb.select(tables.parties)]);
  const modules = Object.hasOwn(meta.settings, 'modules')
    ? resolveTenantModules(meta.settings)
    : ctx.tenant.modules;
  return {
    writable: ctx.writable,
    modules,
    parties: sortParties(rawParties.map(toPartyDto)),
  };
}

/** Updates `tenants.settings.modules` and writes a `settings.modules.update` audit row in the same tx. */
export async function updateTenantModules(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta?: AuditRequestMeta,
): Promise<ActionResult<TenantModules, LedgerErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const parsed = parseOrThrow(updateModulesSchema, rawInput);
    const afterModules = pickModules(parsed);

    const tdb = createTenantDb(ctx, deps);
    await tdb.write(async (w) => {
      const currentMeta = await w.tenantMeta();
      const beforeModules = Object.hasOwn(currentMeta.settings, 'modules')
        ? resolveTenantModules(currentMeta.settings)
        : ctx.tenant.modules;

      // Ensure every MODULE_KEY is explicitly stored
      const normalizedAfter: Record<string, boolean> = {};
      for (const key of MODULE_KEYS) {
        normalizedAfter[key] = afterModules[key];
      }

      await w.updateTenantSettings({ modules: normalizedAfter });
      await audit(w, ctx, {
        action: 'settings.modules.update',
        entityType: 'tenant',
        entityId: ctx.tenant.id,
        before: beforeModules,
        after: afterModules,
        ipAddress: meta?.ipAddress ?? null,
        userAgent: meta?.userAgent ?? null,
      });
    });

    return { ok: true, data: afterModules };
  } catch (err) {
    return mapLedgerError(err);
  }
}

/** Creates a counterparty (person, bank, or org) and audits `party.create` in the same tx. */
export async function createParty(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta?: AuditRequestMeta,
): Promise<ActionResult<PartyDto, LedgerErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(createPartySchema, rawInput);
    const now = new Date();

    const tdb = createTenantDb(ctx, deps);
    const created = await tdb.write(async (w) => {
      const row = await w.insert(tables.parties, {
        id: ulid(),
        type: input.type,
        name: input.name,
        nameBn: input.nameBn,
        mobile: input.mobile,
        address: input.address,
        notes: input.notes,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });
      await audit(w, ctx, {
        action: 'party.create',
        entityType: 'party',
        entityId: row.id,
        before: null,
        after: partyAudit(row),
        ipAddress: meta?.ipAddress ?? null,
        userAgent: meta?.userAgent ?? null,
      });
      return row;
    });

    return { ok: true, data: toPartyDto(created) };
  } catch (err) {
    return mapLedgerError(err);
  }
}

/** Updates a counterparty and audits `party.update` in the same tx. */
export async function updateParty(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta?: AuditRequestMeta,
): Promise<ActionResult<PartyDto, LedgerErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(updatePartySchema, rawInput);

    const tdb = createTenantDb(ctx, deps);
    const updated = await tdb.write(async (w) => {
      const before = await w.require(tables.parties, input.id);
      const next = await w.update(tables.parties, before.id, {
        type: input.type,
        name: input.name,
        nameBn: input.nameBn,
        mobile: input.mobile,
        address: input.address,
        notes: input.notes,
        updatedAt: new Date(),
      });
      if (!next) throw new LedgerError('NOT_FOUND');
      await audit(w, ctx, {
        action: 'party.update',
        entityType: 'party',
        entityId: next.id,
        before: partyAudit(before),
        after: partyAudit(next),
        ipAddress: meta?.ipAddress ?? null,
        userAgent: meta?.userAgent ?? null,
      });
      return next;
    });

    return { ok: true, data: toPartyDto(updated) };
  } catch (err) {
    return mapLedgerError(err);
  }
}

/** Soft-activates or deactivates a counterparty and audits `party.activate` / `party.deactivate` in the same tx. */
export async function togglePartyActive(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  meta?: AuditRequestMeta,
): Promise<ActionResult<PartyDto, LedgerErrorCode>> {
  try {
    requireCan(ctx, 'fund.manage');
    assertWritable(ctx);
    const input = parseOrThrow(togglePartyActiveSchema, rawInput);

    const tdb = createTenantDb(ctx, deps);
    const updated = await tdb.write(async (w) => {
      const before = await w.require(tables.parties, input.id);
      const next = await w.update(tables.parties, before.id, {
        isActive: input.isActive,
        updatedAt: new Date(),
      });
      if (!next) throw new LedgerError('NOT_FOUND');
      await audit(w, ctx, {
        action: input.isActive ? 'party.activate' : 'party.deactivate',
        entityType: 'party',
        entityId: next.id,
        before: partyAudit(before),
        after: partyAudit(next),
        ipAddress: meta?.ipAddress ?? null,
        userAgent: meta?.userAgent ?? null,
      });
      return next;
    });

    return { ok: true, data: toPartyDto(updated) };
  } catch (err) {
    return mapLedgerError(err);
  }
}

import type { Client } from '@libsql/client';
import { and, desc, eq, gt, isNull, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { isSyntheticEmail } from '@/lib/mobile';
import { impersonationSessions, memberships, sessions, tenants, users, type ACCOUNT_TYPES, type MEMBER_ROLES } from '../schema';
import { withWrite, type Db } from '../write';
import { insertAuditRow, listTenantAudit, listTenantAuditActions, type AuditRow, type AuditFilters, type TenantAuditEvent } from './audit';
import { readProfile, writeProfile, type InstitutionProfile } from './institution';
import { insertFeedbackVote, listTenantFeedback } from './feedback';
import { ensureMemberDonorTx } from './member-donor';
import { LEDGER_OWNED, tables, type TenantTable } from './tables';
import { TenantError, type Ctx, type TenantMeta } from './types';

type Row<T extends TenantTable> = T['$inferSelect'];
type NewRow<T extends TenantTable> = Omit<T['$inferInsert'], 'tenantId'>;
type Patch<T extends TenantTable> = Partial<Omit<T['$inferInsert'], 'tenantId' | 'id'>>;

export interface LedgerAccountSpec {
  fundId: string;
  type: (typeof ACCOUNT_TYPES)[number];
  headId: string | null;
  paymentMethodId: string | null;
  partyId?: string | null;
  key: string;
  name: string;
}

export interface TenantMemberRow {
  membershipId: string;
  userId: string;
  name: string;
  mobile: string | null;
  email: string | null;
  role: (typeof MEMBER_ROLES)[number];
  status: 'invited' | 'active' | 'disabled';
  invitedBy: string | null;
  createdAt: Date;
}

type DonorEntryRow = Pick<Row<typeof tables.journalEntries>, 'id' | 'entryDate' | 'type' | 'amount' | 'memo' | 'slipNumber'> & {
  paymentMethod: string | null;
  receiptBookNumber: string | null;
};

export interface TenantReader {
  /** Rows of THIS tenant. An extra `where` can only narrow the result: it is AND-ed with the tenant filter. */
  select<T extends TenantTable>(table: T, where?: SQL): Promise<Row<T>[]>;
  /** One row by id, or null (also null when the id belongs to another tenant). */
  get<T extends TenantTable>(table: T, id: string): Promise<Row<T> | null>;
  /**
   * Like get(), but throws NOT_FOUND. EVERY id that arrives from a request (fundId, headId, donorId...) goes
   * through this before use: a foreign key proves the row exists, not that it belongs to this tenant.
   */
  require<T extends TenantTable>(table: T, id: string): Promise<Row<T>>;
  /** Fresh tenant metadata (status, receiptPrefix, settings) scoped to this tenant. */
  tenantMeta(): Promise<TenantMeta>;
  institutionProfile(): Promise<InstitutionProfile>;
  listDonorEntries(donorId: string, offset: number, limit: number): Promise<DonorEntryRow[]>;
  listAuditActions(): Promise<string[]>;
  listAudit(filters: AuditFilters): Promise<TenantAuditEvent[]>;
  listFeedback(): ReturnType<typeof listTenantFeedback>;
  /**
   * Distinct fund IDs of THIS tenant whose `is_restricted` flag is frozen by `fund_restriction_frozen`
   * (any journal line or a pending outgoing interfund transfer).
   */
  lockedFundIds(): Promise<string[]>;
  /** Safe public member directory for THIS tenant (synthetic phone emails nulled, never exposes secrets). */
  listTenantMembers(): Promise<TenantMemberRow[]>;
}

export interface TenantWriter extends TenantReader {
  /** Inserts with tenant_id forced to the caller's tenant, whatever `values` contains. */
  insert<T extends TenantTable>(table: T, values: NewRow<T>): Promise<Row<T>>;
  /** Updates one row of this tenant. Returns the row, or null if it is not in this tenant. Cannot change id or tenant_id. */
  update<T extends TenantTable>(table: T, id: string, patch: Patch<T>): Promise<Row<T> | null>;
  /** Replaces the `head_funds` allow-list for one head of THIS tenant inside this write transaction. */
  syncHeadFunds(headId: string, fundIds: readonly string[]): Promise<void>;
  /** Replaces the `member_head_scopes` allow-list for one membership of THIS tenant inside this write transaction. */
  syncMemberHeadScopes(membershipId: string, headIds: readonly string[]): Promise<void>;
  /** Deletes a `period_locks` row for THIS tenant inside this write transaction. Ledger-writer only. */
  deletePeriodLock(period: string): Promise<boolean>;
  /** Updates profile fields and reserves its former URL name inside this write transaction. */
  updateInstitutionProfile(profile: InstitutionProfile, previousSlug: string): Promise<boolean>;
  /** Merges non-relational preferences into `tenants.settings` for THIS tenant inside this write transaction. */
  updateTenantSettings(patch: Record<string, unknown>): Promise<Record<string, unknown>>;
  voteForFeedback(id: string): Promise<boolean>;
  /** Appends an audit row IN THIS transaction (tenant_id forced), so it commits or rolls back with the mutation. */
  audit(row: Omit<AuditRow, 'tenantId'>): Promise<void>;
  /** Ensures an active staff/role-holder user also has a donor profile in THIS tenant. */
  ensureMemberDonor(userId: string, meta?: { ipAddress?: string | null; userAgent?: string | null }): Promise<void>;
  /** Resolves or creates a ledger account by (tenant_id, key). Ledger-writer only. */
  ensureLedgerAccount(spec: LedgerAccountSpec): Promise<Row<typeof tables.ledgerAccounts>>;
  /** Atomically increments and returns the next continuous gapless receipt sequence number for the tenant. Ledger-writer only. */
  nextReceiptSeq(year?: number): Promise<number>;
}

export interface TenantDb extends TenantReader {
  readonly tenantId: string;
  /**
   * Runs `fn` in ONE write transaction (withWrite: pragmas on, commit, rollback on throw). Refused for a
   * suspended tenant. There is deliberately no delete: master data is deactivated, money is reversed.
   */
  write<R>(fn: (w: TenantWriter) => Promise<R>): Promise<R>;
}

export interface TenantDbDeps {
  db: Db;
  client: Client;
}

type AnyTable = SQLiteTable & { tenantId: SQLiteColumn; id?: SQLiteColumn };
// Drizzle's builders are typed per table; the repo is generic over all tenant tables, so the dynamic calls are
// typed through these small interfaces (the public signatures above stay fully typed).
interface LooseDb {
  insert(t: unknown): { values(v: unknown): { returning(): Promise<unknown[]> } };
  update(t: unknown): { set(v: unknown): { where(c: unknown): { returning(): Promise<unknown[]> } } };
}
const col = (t: unknown) => (t as AnyTable).tenantId;
const idCol = (t: unknown) => {
  const c = (t as AnyTable).id;
  if (!c) throw new TenantError('NO_ID_COLUMN', 'this table has no single id column');
  return c;
};

/** Rechecks live tenant authorization inside an open write transaction. */
export async function assertTenantWriteAccess(tx: Db, ctx: Ctx): Promise<void> {
  if (!ctx.writable) throw new TenantError('TENANT_SUSPENDED');

  const tenantId = ctx.tenant.id;
  const [current] = await tx.select({
    tenantStatus: tenants.status,
    membershipRole: memberships.role,
    userActive: users.isActive,
    userSuperAdmin: users.isSuperAdmin,
    userMustChangePassword: users.mustChangePassword,
  }).from(tenants)
    .leftJoin(memberships, and(
      eq(memberships.tenantId, tenants.id),
      eq(memberships.id, ctx.membership.id),
      eq(memberships.userId, ctx.user.id),
      eq(memberships.status, 'active'),
    ))
    .leftJoin(users, eq(users.id, memberships.userId))
    .where(eq(tenants.id, tenantId)).limit(1);

  if (!current) throw new TenantError('NOT_FOUND');
  if (current.tenantStatus !== 'active') throw new TenantError('TENANT_SUSPENDED');
  if (current.membershipRole !== ctx.role || !current.userActive) {
    throw new TenantError('FORBIDDEN_FIELD');
  }

  if (!ctx.impersonation) return;
  if (current.userSuperAdmin || current.userMustChangePassword) {
    throw new TenantError('FORBIDDEN_FIELD');
  }

  const now = new Date();
  const access = impersonationSessions;
  const [active] = await tx.select({ id: access.id }).from(access)
    .innerJoin(sessions, eq(sessions.id, ctx.impersonation.originalSessionId))
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(
      eq(access.id, ctx.impersonation.id), eq(access.tenantId, tenantId),
      eq(access.targetUserId, ctx.user.id), eq(access.actorUserId, ctx.actor.id),
      eq(access.mode, 'write'), isNull(access.endedAt), gt(access.expiresAt, now),
      eq(sessions.userId, ctx.actor.id), gt(sessions.expiresAt, now),
      eq(users.isActive, true), eq(users.isSuperAdmin, true),
    )).limit(1);
  if (!active) throw new TenantError('FORBIDDEN_FIELD');
}

/**
 * The tenant-scoped repository. Every query it builds carries `tenant_id = ctx.tenant.id`; insert stamps
 * it; update/get match id AND tenant. The raw database, client and execute() are not exposed.
 * `opts.ledgerWriter` is for src/server/ledger only: it may write the ledger-owned tables.
 */
export function createTenantDb(ctx: Ctx, { db, client }: TenantDbDeps, opts: { ledgerWriter?: boolean } = {}): TenantDb {
  const tenantId = ctx.tenant.id;

  const reader = (d: Db): TenantReader => {
    const get: TenantReader['get'] = async (table, id) => {
      const [row] = await d.select().from(table as never).where(and(eq(idCol(table), id), eq(col(table), tenantId))).limit(1);
      return (row ?? null) as never;
    };
    return {
      listDonorEntries(donorId, offset, limit) {
        const entries = tables.journalEntries;
        const methods = tables.paymentMethods;
        const books = tables.receiptBooks;
        const links = tables.receiptBookLinks;
        return d.select({
          id: entries.id, entryDate: entries.entryDate, type: entries.type,
          amount: entries.amount, memo: entries.memo,
          slipNumber: sql<string | null>`COALESCE(CAST(${links.page} AS TEXT), ${entries.slipNumber})`,
          paymentMethod: methods.label,
          receiptBookNumber: books.bookNumber,
        }).from(entries).leftJoin(methods, and(
          eq(methods.tenantId, tenantId),
          eq(methods.id, entries.paymentMethodId),
        )).leftJoin(links, and(
          eq(links.tenantId, tenantId),
          eq(links.entryId, entries.id),
        )).leftJoin(books, and(
          eq(books.tenantId, tenantId),
          eq(books.id, sql`COALESCE(${links.bookId}, ${entries.receiptBookId})`),
        )).where(and(
          eq(entries.tenantId, tenantId),
          eq(entries.donorId, donorId),
          eq(entries.status, 'posted'),
        )).orderBy(desc(entries.entryDate), desc(entries.id)).limit(limit).offset(offset);
      },
      async select(table, where) {
        // the caller's condition is parenthesised: `a OR b` must not escape the tenant filter by precedence
        const cond = where ? and(eq(col(table), tenantId), sql`(${where})`) : eq(col(table), tenantId);
        return (await d.select().from(table as never).where(cond)) as never;
      },
      get,
      async require(table, id) {
        const row = await get(table, id);
        if (!row) throw new TenantError('NOT_FOUND');
        return row;
      },
      async institutionProfile() {
        if (ctx.role !== 'inst_admin') throw new TenantError('FORBIDDEN_FIELD');
        return readProfile(d, tenantId);
      },
      async listAuditActions() {
        if (ctx.role !== 'inst_admin') throw new TenantError('FORBIDDEN_FIELD');
        return listTenantAuditActions(d, tenantId);
      },
      async listAudit(filters) {
        if (ctx.role !== 'inst_admin') throw new TenantError('FORBIDDEN_FIELD');
        return listTenantAudit(d, tenantId, filters);
      },
      listFeedback: () => listTenantFeedback(d, tenantId, ctx.user.id),
      async tenantMeta() {
        const [row] = await d
          .select({
            status: tenants.status,
            receiptPrefix: tenants.receiptPrefix,
            settings: tenants.settings,
          })
          .from(tenants)
          .where(eq(tenants.id, tenantId))
          .limit(1);
        if (!row) throw new TenantError('NOT_FOUND');
        return {
          status: row.status,
          receiptPrefix: row.receiptPrefix,
          settings: Object.freeze({ ...(row.settings ?? {}) }),
        };
      },
      async lockedFundIds() {
        const [lineFunds, transferFunds] = await Promise.all([
          d
            .selectDistinct({ fundId: tables.journalLines.fundId })
            .from(tables.journalLines)
            .where(eq(tables.journalLines.tenantId, tenantId)),
          d
            .selectDistinct({ fundId: tables.interfundTransfers.fromFundId })
            .from(tables.interfundTransfers)
            .where(
              and(
                eq(tables.interfundTransfers.tenantId, tenantId),
                eq(tables.interfundTransfers.status, 'pending_approval'),
              ),
            ),
        ]);
        return [...new Set([...lineFunds.map((r) => r.fundId), ...transferFunds.map((r) => r.fundId)])];
      },
      async listTenantMembers() {
        const joined = await d
          .select({
            membershipId: tables.memberships.id,
            userId: tables.memberships.userId,
            name: users.name,
            mobile: users.mobile,
            email: users.email,
            role: tables.memberships.role,
            status: tables.memberships.status,
            invitedBy: tables.memberships.invitedBy,
            createdAt: tables.memberships.createdAt,
          })
          .from(tables.memberships)
          .innerJoin(users, eq(users.id, tables.memberships.userId))
          .where(eq(tables.memberships.tenantId, tenantId));

        return joined.map((r) => ({
          membershipId: r.membershipId,
          userId: r.userId,
          name: r.name,
          mobile: r.mobile,
          email: isSyntheticEmail(r.email) ? null : r.email,
          role: r.role,
          status: r.status,
          invitedBy: r.invitedBy,
          createdAt: r.createdAt,
        }));
      },
    };
  };

  const guardWrite = (table: TenantTable) => {
    if (!ctx.writable) throw new TenantError('TENANT_SUSPENDED');
    if (table === tables.tenantSlugAliases) throw new TenantError('FORBIDDEN_FIELD');
    if (LEDGER_OWNED.has(table) && !opts.ledgerWriter) {
      throw new TenantError('LEDGER_ONLY', 'money and approval tables are written only by src/server/ledger services');
    }
  };

  const writer = (d: Db): TenantWriter => ({
    ...reader(d),
    async insert(table, values) {
      guardWrite(table);
      const [row] = await (d as unknown as LooseDb)
        .insert(table)
        .values({ ...(values as object), tenantId }) // tenantId last: it always wins
        .returning();
      return row as never;
    },
    async update(table, id, patch) {
      guardWrite(table);
      if ('tenantId' in (patch as object) || 'id' in (patch as object)) {
        throw new TenantError('FORBIDDEN_FIELD', 'id and tenantId cannot be changed');
      }
      const [row] = await (d as unknown as LooseDb)
        .update(table)
        .set(patch)
        .where(and(eq(idCol(table), id), eq(col(table), tenantId)))
        .returning();
      return (row ?? null) as never;
    },
    async syncHeadFunds(headId, fundIds) {
      guardWrite(tables.headFunds);
      await d
        .delete(tables.headFunds)
        .where(and(eq(tables.headFunds.tenantId, tenantId), eq(tables.headFunds.headId, headId)));
      const unique = [...new Set(fundIds)];
      if (unique.length > 0) {
        await d.insert(tables.headFunds).values(unique.map((fundId) => ({ tenantId, headId, fundId })));
      }
    },
    async voteForFeedback(id) {
      guardWrite(tables.feedback);
      await reader(d).require(tables.feedback, id);
      return insertFeedbackVote(d, id, ctx.user.id);
    },
    async syncMemberHeadScopes(membershipId, headIds) {
      guardWrite(tables.memberHeadScopes);
      await d
        .delete(tables.memberHeadScopes)
        .where(and(eq(tables.memberHeadScopes.tenantId, tenantId), eq(tables.memberHeadScopes.membershipId, membershipId)));
      const unique = [...new Set(headIds)];
      if (unique.length > 0) {
        await d.insert(tables.memberHeadScopes).values(unique.map((headId) => ({ tenantId, membershipId, headId })));
      }
    },
    async deletePeriodLock(period) {
      guardWrite(tables.periodLocks);
      const deleted = await d
        .delete(tables.periodLocks)
        .where(and(eq(tables.periodLocks.tenantId, tenantId), eq(tables.periodLocks.period, period)))
        .returning({ period: tables.periodLocks.period });
      return deleted.length > 0;
    },
    async updateInstitutionProfile(profile, previousSlug) {
      const [membership] = await d.select({ role: tables.memberships.role })
        .from(tables.memberships)
        .innerJoin(users, eq(users.id, tables.memberships.userId))
        .innerJoin(tenants, eq(tenants.id, tables.memberships.tenantId))
        .where(and(
          eq(tables.memberships.tenantId, tenantId),
          eq(tables.memberships.userId, ctx.user.id),
          eq(tables.memberships.status, 'active'),
          eq(users.isActive, true),
          eq(tenants.status, 'active'),
        ));
      if (ctx.role !== 'inst_admin' || membership?.role !== 'inst_admin') throw new TenantError('FORBIDDEN_FIELD');
      return writeProfile(d, tenantId, profile, previousSlug);
    },
    async updateTenantSettings(patch) {
      if (!ctx.writable) throw new TenantError('TENANT_SUSPENDED');
      const [row] = await d
        .select({ settings: tenants.settings })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      if (!row) throw new TenantError('NOT_FOUND');
      const merged = { ...(row.settings ?? {}), ...patch };
      await d
        .update(tenants)
        .set({ settings: merged, updatedAt: new Date() })
        .where(eq(tenants.id, tenantId));
      return merged;
    },
    async audit(row) {
      if (!ctx.writable) throw new TenantError('TENANT_SUSPENDED');
      await insertAuditRow(d, { ...row, tenantId });
    },
    async ensureMemberDonor(userId, meta) {
      if (!ctx.writable) throw new TenantError('TENANT_SUSPENDED');
      const [u] = await d
        .select({ id: users.id, name: users.name, mobile: users.mobile, email: users.email })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!u) return;
      await ensureMemberDonorTx(d, {
        tenantId,
        user: u,
        actorUserId: ctx.actor.id,
        effectiveUserId: ctx.user.id,
        impersonationSessionId: ctx.impersonation?.id ?? null,
        meta,
      });
    },
    async ensureLedgerAccount(spec) {
      guardWrite(tables.ledgerAccounts);
      const cond = and(eq(tables.ledgerAccounts.tenantId, tenantId), eq(tables.ledgerAccounts.key, spec.key));
      const [existing] = await d.select().from(tables.ledgerAccounts).where(cond).limit(1);
      if (existing) return existing;

      await d
        .insert(tables.ledgerAccounts)
        .values({ ...spec, partyId: spec.partyId ?? null, tenantId }) // tenantId last: it always wins
        .onConflictDoNothing({ target: [tables.ledgerAccounts.tenantId, tables.ledgerAccounts.key] });

      const [created] = await d.select().from(tables.ledgerAccounts).where(cond).limit(1);
      if (!created) throw new TenantError('NOT_FOUND');
      return created;
    },
    async nextReceiptSeq(_year) {
      guardWrite(tables.receiptSequences);
      if (_year !== undefined && (!Number.isInteger(_year) || _year < 2000 || _year > 2999)) {
        throw new RangeError(`invalid receipt year: ${_year}`);
      }
      const CONTINUOUS_RECEIPT_YEAR = 0;
      const [row] = await d
        .insert(tables.receiptSequences)
        .values({
          tenantId,
          year: CONTINUOUS_RECEIPT_YEAR,
          lastNo: sql`COALESCE((SELECT MAX(${tables.receipts.seq}) FROM ${tables.receipts} WHERE ${tables.receipts.tenantId} = ${tenantId}), 0) + 1`,
        })
        .onConflictDoUpdate({
          target: [tables.receiptSequences.tenantId, tables.receiptSequences.year],
          set: { lastNo: sql`${tables.receiptSequences.lastNo} + 1` },
        })
        .returning({ lastNo: tables.receiptSequences.lastNo });
      if (!row) throw new Error('missing receipt sequence row');
      return row.lastNo;
    },
  });

  return {
    tenantId,
    ...reader(db),
    async write(fn) {
      if (!ctx.writable) throw new TenantError('TENANT_SUSPENDED');
      return withWrite(client, async (tx) => {
        await assertTenantWriteAccess(tx, ctx);
        return fn(writer(tx));
      });
    },
  };
}

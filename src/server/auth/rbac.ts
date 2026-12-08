import type { Ctx, Role } from '@/db/repo';
import { toEntryDate, todayDhaka } from '@/lib/date';

/**
 * Server-side authorisation (CONTEXT §5). The UI hides buttons; this decides. Every Server Action runs
 *   const ctx = await getCtx(slug); requireRole(ctx, ...) / requireCan(ctx, ...); assertWritable(ctx);
 *
 * Super Admin (platform) and donor capabilities are not tenant roles and live with their own code
 * (src/server/admin, donor portal): a tenant Ctx only ever carries inst_admin, cashier or collector.
 */
export type AuthzCode = 'FORBIDDEN' | 'READ_ONLY' | 'TENANT_SUSPENDED';

export class AuthzError extends Error {
  constructor(public readonly code: AuthzCode) {
    super(code);
    this.name = 'AuthzError';
  }
}

/** inst_admin > cashier > collector. Unknown roles rank 0 and pass nothing. */
const RANK: Readonly<Record<Role, number>> = { inst_admin: 3, cashier: 2, collector: 1 };

export function requireRole(ctx: Ctx, minimum: Role): void {
  const have = Object.hasOwn(RANK, ctx.role) ? RANK[ctx.role] : 0;
  // a mistyped `minimum` (JS callers, casts) must deny: `have < undefined` is false, which would let everybody in
  if (have === 0 || !Object.hasOwn(RANK, minimum) || have < RANK[minimum]) throw new AuthzError('FORBIDDEN');
}

/** What a rule may look at. A missing field makes a conditional rule deny (fail closed). */
export interface Entity {
  headId?: string;
  /** The collector's assigned heads (member_head_scopes), loaded by the caller through tenantDb. */
  assignedHeadIds?: readonly string[];
  /** Business date 'YYYY-MM-DD' (Asia/Dhaka). */
  entryDate?: string;
  /** When the entry was posted. */
  postedAt?: Date;
  /** The user who created the entry/receipt. */
  createdBy?: string;
}

type Condition = (ctx: Ctx, e: Entity, now: Date) => boolean;

const assignedHead: Condition = (_c, e) => !!e.headId && !!e.assignedHeadIds?.includes(e.headId);
const own: Condition = (c, e) => !!e.createdBy && e.createdBy === c.user.id;

const CONDITIONS = {
  assignedHead,
  assignedHeadToday: (c, e, now) => assignedHead(c, e, now) && e.entryDate === todayDhaka(now),
  own,
  ownSameDay: (c, e, now) => own(c, e, now) && !!e.postedAt && toEntryDate(e.postedAt) === todayDhaka(now),
} as const satisfies Record<string, Condition>;

type Rule = true | keyof typeof CONDITIONS;
type Matrix = Readonly<Record<string, Readonly<Partial<Record<Role, Rule>>>>>;

/**
 * The CONTEXT §5 matrix as data. A role that is absent from a row has NO access; a capability that is not
 * a key here is denied for everybody. `true` = unconditional, a string names the condition above.
 */
export const MATRIX = {
  'fund.manage': { inst_admin: true }, // funds, heads, sub-types, payment methods CRUD
  'user.manage': { inst_admin: true }, // users, roles, collector head scopes
  'transfer.manage': { inst_admin: true },
  'period.manage': { inst_admin: true }, // lock/unlock, overdraft toggle, opening balance
  'entry.income': { inst_admin: true, cashier: true, collector: 'assignedHeadToday' },
  'entry.expense': { inst_admin: true, cashier: true },
  'goods.receive': { inst_admin: true, cashier: true, collector: 'assignedHead' },
  'goods.dispose': { inst_admin: true, cashier: true }, // sell / distribute
  'goods.writeoff': { inst_admin: true },
  'donor.manage': { inst_admin: true, cashier: true }, // donors and pledges
  'donor.quickadd': { inst_admin: true, cashier: true, collector: true },
  'donor.pin.reset': { inst_admin: true, cashier: true },
  'entry.reverse': { inst_admin: true, cashier: 'ownSameDay' },
  'report.all': { inst_admin: true, cashier: true },
  'report.own': { inst_admin: true, cashier: true, collector: true },
  'receipt.share': { inst_admin: true, cashier: true, collector: 'own' },
  'receipt_book.manage': { inst_admin: true },
  'receipt_book.view_all': { inst_admin: true },
  'receipt.rotate_link': { inst_admin: true },
  'feedback.submit': { inst_admin: true, cashier: true },
} as const satisfies Matrix;

export type Capability = keyof typeof MATRIX;

/**
 * Can this context do `capability`, optionally on `entity`? Unknown capability, unknown role, missing
 * entity field: false. `now` is injectable for tests. Never throws.
 */
export function can(ctx: Ctx, capability: string, entity: Entity = {}, now: Date = new Date()): boolean {
  if (ctx.impersonation && capability === 'donor.pin.reset') return false;
  if (!Object.hasOwn(MATRIX, capability)) return false;
  const row = MATRIX[capability as Capability] as Partial<Record<Role, Rule>>;
  if (!Object.hasOwn(RANK, ctx.role) || !Object.hasOwn(row, ctx.role)) return false;
  const rule = row[ctx.role];
  if (rule === true) return true;
  return rule ? CONDITIONS[rule](ctx, entity, now) : false;
}

/** can(), as a guard. */
export function requireCan(ctx: Ctx, capability: string, entity: Entity = {}, now: Date = new Date()): void {
  if (!can(ctx, capability, entity, now)) throw new AuthzError('FORBIDDEN');
}

/**
 * Refuses writes in a context that is read-only: a suspended tenant, and (P11) a Super Admin impersonating
 * in read mode. resolveCtx sets `writable`; Ctx is frozen, so a handler cannot flip it.
 */
export function assertWritable(ctx: Ctx): void {
  if (ctx.writable) return;
  throw new AuthzError(ctx.tenant.status === 'suspended' ? 'TENANT_SUSPENDED' : 'READ_ONLY');
}

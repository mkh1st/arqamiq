import { eq, type InferSelectModel } from 'drizzle-orm';
import { z } from 'zod';
import { tables, type Ctx, type TenantDbDeps } from '@/db/repo';
import { createTenantDb } from '@/db/repo';
import { ulid } from '@/lib/ulid';
import { audit } from '@/server/audit';
import { AuthzError, assertWritable, can, hasCapability, requireCan } from '@/server/auth/rbac';
import { LedgerError, mapLedgerError, type ActionResult } from '@/server/ledger/errors';
import { isValidTenantR2Key } from '@/server/ledger/post';
import { bindVoucherKey, buildR2ObjectKey, MAX_GET_EXPIRES_SEC, MAX_PUT_EXPIRES_SEC, MIME_EXT, readR2Env, signR2Url } from './r2';
import { getAttachmentUrlSchema, presignRequestSchema, saveAttachmentSchema } from './schemas';

export type AttachmentRow = InferSelectModel<typeof tables.attachments>;

export interface PresignResultData {
  url: string;
  r2Key: string;
  method: 'PUT';
  headers: { 'Content-Type': string; 'If-None-Match'?: '*' };
  expiresInSec: number;
}

export interface SignedGetData {
  url: string;
  expiresInSec: number;
}

export interface UploadOpts {
  now?: Date;
  ipAddress?: string | null;
  userAgent?: string | null;
}

function requireUploadActor(ctx: Ctx): void {
  if (!hasCapability(ctx, 'entry.income') && !can(ctx, 'entry.expense') && !hasCapability(ctx, 'goods.receive') && !can(ctx, 'donor.manage')) {
    throw new AuthzError('FORBIDDEN');
  }
}

/** Issues a 5-minute presigned R2 PUT URL scoped to `${ctx.tenant.id}/...`. */
export async function createUploadPresign(
  ctx: Ctx,
  env: Record<string, string | undefined>,
  rawInput: unknown,
  now: Date = new Date(),
): Promise<ActionResult<PresignResultData>> {
  const parsed = presignRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }

  try {
    assertWritable(ctx);
    requireUploadActor(ctx);
    const cfg = readR2Env(env);
    const { entryKey, expenseEntryKey, mime, sizeBytes } = parsed.data;
    const baseKey = buildR2ObjectKey(ctx.tenant.id, mime, now);
    if (expenseEntryKey) requireCan(ctx, 'entry.expense', {}, now);
    const boundKey = expenseEntryKey ?? entryKey;
    const r2Key = boundKey
      ? bindVoucherKey(cfg, { r2Key: baseKey, mime, sizeBytes }, ctx.user.id, ctx.actor.id, boundKey)
      : baseKey;
    const url = signR2Url(cfg, {
      method: 'PUT',
      key: r2Key,
      contentType: parsed.data.mime,
      contentLength: parsed.data.sizeBytes,
      createOnly: Boolean(boundKey),
      expiresInSec: MAX_PUT_EXPIRES_SEC,
      now,
    });
    return {
      ok: true,
      data: {
        url,
        r2Key,
        method: 'PUT',
        headers: boundKey ? { 'Content-Type': mime, 'If-None-Match': '*' } : { 'Content-Type': mime },
        expiresInSec: MAX_PUT_EXPIRES_SEC,
      },
    };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'upload.presign',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/** Saves an attachment row after verifying tenant key prefix, referenced entity ownership, role, and audit. */
export async function saveAttachment(
  ctx: Ctx,
  deps: TenantDbDeps,
  rawInput: unknown,
  opts: UploadOpts = {},
): Promise<ActionResult<AttachmentRow>> {
  const parsed = saveAttachmentSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }
  const input = parsed.data;
  const now = opts.now ?? new Date();

  try {
    assertWritable(ctx);
    requireUploadActor(ctx);
    if (!isValidTenantR2Key(ctx.tenant.id, input.r2Key) || !input.r2Key.endsWith(`.${MIME_EXT[input.mime]}`)) {
      throw new LedgerError('INVALID_ATTACHMENT');
    }

    if (input.entityType === 'tenant') {
      requireCan(ctx, 'fund.manage');
    } else if (input.entityType === 'interfund_transfer') {
      requireCan(ctx, 'transfer.manage');
    } else if (input.entityType === 'feedback') {
      requireCan(ctx, 'feedback.submit');
    }

    const tdb = createTenantDb(ctx, deps);
    const row = await tdb.write(async (w) => {
      const existingKey = await w.select(tables.attachments, eq(tables.attachments.r2Key, input.r2Key));
      if (existingKey.length > 0) {
        throw new LedgerError('INVALID_ATTACHMENT');
      }
      if (input.entityType === 'tenant') {
        if (input.entityId !== ctx.tenant.id) throw new LedgerError('NOT_FOUND');
      } else if (input.entityType === 'journal_entry') {
        const je = await w.require(tables.journalEntries, input.entityId);
        if (!can(ctx, 'report.all') && je.createdBy !== ctx.user.id) {
          throw new LedgerError('FORBIDDEN');
        }
      } else if (input.entityType === 'inventory_item') {
        await w.require(tables.inventoryItems, input.entityId);
      } else if (input.entityType === 'interfund_transfer') {
        await w.require(tables.interfundTransfers, input.entityId);
      } else if (input.entityType === 'feedback') {
        await w.require(tables.feedback, input.entityId);
      }

      const inserted = await w.insert(tables.attachments, {
        id: ulid(),
        entityType: input.entityType,
        entityId: input.entityId,
        r2Key: input.r2Key,
        mime: input.mime,
        sizeBytes: input.sizeBytes,
        width: input.width,
        height: input.height,
        uploadedBy: ctx.actor.id,
        createdAt: now,
      });

      await audit(w, ctx, {
        action: 'attachment.create',
        entityType: 'attachment',
        entityId: inserted.id,
        before: null,
        after: {
          targetType: input.entityType,
          targetId: input.entityId,
          r2Key: inserted.r2Key,
          mime: inserted.mime,
          sizeBytes: inserted.sizeBytes,
        },
        ipAddress: opts.ipAddress ?? null,
        userAgent: opts.userAgent ?? null,
      });

      return inserted;
    });

    return { ok: true, data: row };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'attachment.save',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

/** Signs a 1-hour GET URL for an attachment belonging to `ctx.tenant.id`. */
export async function getSignedAttachmentUrl(
  ctx: Ctx,
  deps: TenantDbDeps,
  env: Record<string, string | undefined>,
  rawInput: unknown,
  now: Date = new Date(),
): Promise<ActionResult<SignedGetData>> {
  const parsed = getAttachmentUrlSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fieldErrors = { ...z.flattenError(parsed.error).fieldErrors } as Record<string, string[]>;
    return { ok: false, code: 'INVALID_INPUT', fieldErrors };
  }

  try {
    if (!can(ctx, 'report.all') && !can(ctx, 'report.own') && !hasCapability(ctx, 'receipt.share')) {
      throw new AuthzError('FORBIDDEN');
    }
    const tdb = createTenantDb(ctx, deps);
    const att = await tdb.require(tables.attachments, parsed.data.attachmentId);
    if (!isValidTenantR2Key(ctx.tenant.id, att.r2Key)) {
      throw new LedgerError('INVALID_ATTACHMENT');
    }
    if (!can(ctx, 'report.all')) {
      const ownUpload = att.uploadedBy === ctx.user.id || att.uploadedBy === ctx.actor.id;
      if (att.entityType === 'journal_entry') {
        const je = await tdb.require(tables.journalEntries, att.entityId);
        if (!ownUpload && je.createdBy !== ctx.user.id) {
          throw new LedgerError('FORBIDDEN');
        }
      } else if (att.entityType !== 'inventory_item' || !ownUpload) {
        throw new LedgerError('FORBIDDEN');
      }
    }

    const cfg = readR2Env(env);
    const url = signR2Url(cfg, {
      method: 'GET',
      key: att.r2Key,
      expiresInSec: MAX_GET_EXPIRES_SEC,
      now,
    });
    return { ok: true, data: { url, expiresInSec: MAX_GET_EXPIRES_SEC } };
  } catch (err) {
    const mapped = mapLedgerError(err);
    if (mapped.code === 'SERVER_ERROR') {
      console.error({
        action: 'attachment.signGet',
        tenantId: ctx.tenant.id,
        userId: ctx.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return mapped;
  }
}

import { createHash } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { createTenantDb, tables, type Ctx, type InstitutionProfile, type TenantDbDeps } from '@/db/repo';
import { audit } from '@/server/audit';
import { assertWritable, requireRole } from '@/server/auth/rbac';
import { isValidTenantR2Key } from '@/server/ledger/post';
import { MIME_EXT, readR2Env, signR2Url } from '@/server/uploads/r2';
import { customSlug, optional, profileFields } from './schemas';

const imageMimeTypes = ['image/png', 'image/jpeg', 'image/webp'] as const;
const profileSchema = z.object({
  ...profileFields,
  slug: z.string().trim().toLowerCase().max(64, 'tooLong'),
  version: z.string().regex(/^[a-f0-9]{64}$/, 'invalid'),
  logoAttachmentId: optional(z.string().max(64, 'invalid')),
});

export async function listInstitutionLogos(ctx: Ctx, deps: TenantDbDeps) {
  requireRole(ctx, 'inst_admin');
  return createTenantDb(ctx, deps).select(tables.attachments, and(
    eq(tables.attachments.entityType, 'tenant'),
    eq(tables.attachments.entityId, ctx.tenant.id),
    inArray(tables.attachments.mime, imageMimeTypes),
  ));
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

export const profileVersion = (profile: InstitutionProfile) => digest(JSON.stringify(profile));

const auditProfile = ({ logoKey, ...fields }: InstitutionProfile) => ({
  ...fields,
  logoReference: logoKey ? digest(logoKey).slice(0, 12) : null,
});

export async function updateInstitutionProfile(ctx: Ctx, deps: TenantDbDeps, input: unknown) {
  requireRole(ctx, 'inst_admin');
  assertWritable(ctx);
  const parsed = profileSchema.safeParse(input);
  const invalid = (fieldErrors: Record<string, string[]>) => ({ ok: false as const, code: 'INVALID_INPUT' as const, fieldErrors });
  if (!parsed.success) return invalid(z.flattenError(parsed.error).fieldErrors);
  const { logoAttachmentId, version, ...values } = parsed.data;
  return createTenantDb(ctx, deps).write(async (w) => {
    const before = await w.institutionProfile();
    if (profileVersion(before) !== version) return { ok: false as const, code: 'PROFILE_CHANGED' as const };
    if (before.slug !== values.slug && !customSlug.safeParse(values.slug).success) return invalid({ slug: ['invalid'] });
    let logoKey = before.logoKey;
    if (logoAttachmentId === 'remove') {
      logoKey = null;
    } else if (logoAttachmentId) {
      const att = await w.get(tables.attachments, logoAttachmentId);
      const mime = imageMimeTypes.find((type) => type === att?.mime);
      if (!att || att.entityType !== 'tenant' || att.entityId !== ctx.tenant.id || !mime
        || !isValidTenantR2Key(ctx.tenant.id, att.r2Key) || !att.r2Key.endsWith(`.${MIME_EXT[mime]}`)) {
        return invalid({ logoAttachmentId: ['invalid'] });
      }
      logoKey = att.r2Key;
    }
    const after = { ...values, nameBn: values.nameBn ?? null, logoKey };
    if (Object.keys(after).some((key) => after[key as keyof InstitutionProfile] !== before[key as keyof InstitutionProfile])) {
      if (!await w.updateInstitutionProfile(after, before.slug)) return invalid({ slug: ['taken'] });
      await audit(w, ctx, {
        action: 'tenant.profile.update', entityType: 'tenant', entityId: ctx.tenant.id,
        before: auditProfile(before), after: auditProfile(after),
      });
    }
    return { ok: true as const, slug: after.slug };
  });
}

export async function uploadInstitutionLogo(ctx: Ctx, deps: TenantDbDeps, file: unknown) {
  requireRole(ctx, 'inst_admin');
  assertWritable(ctx);
  if (!(file instanceof File) || file.type !== 'image/webp' || file.size < 16 || file.size > 50 * 1024) {
    return false;
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP'
    || bytes.readUInt32LE(4) !== bytes.length - 8) return false;
  const logoKey = `${ctx.tenant.id}/branding/logo.webp`;
  const url = signR2Url(readR2Env(process.env), {
    method: 'PUT', key: logoKey, contentType: 'image/webp', contentLength: bytes.length, expiresInSec: 60,
  });
  const response = await fetch(url, {
    method: 'PUT', headers: { 'Content-Type': 'image/webp', 'Content-Length': String(bytes.length) },
    body: new Uint8Array(bytes), redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return false;
  return createTenantDb(ctx, deps).write(async (w) => {
    const before = await w.institutionProfile();
    await w.updateInstitutionProfile({ ...before, logoKey }, before.slug);
    await audit(w, ctx, {
      action: 'tenant.logo.upload', entityType: 'tenant', entityId: ctx.tenant.id,
      before: auditProfile(before),
      after: { ...auditProfile({ ...before, logoKey }), checksum: createHash('sha256').update(bytes).digest('hex') },
    });
    return true;
  });
}

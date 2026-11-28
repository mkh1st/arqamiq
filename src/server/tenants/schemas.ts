import { z } from 'zod';
import { normalizeBdMobile } from '@/lib/mobile';
import { INSTITUTION_TYPES } from './presets';

export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin', 'api', 'app', 'auth', 'login', 'logout', 'signup', 'me', 't', 'd', 'new', 'institution', 'donor', 'donors',
  'receipt', 'receipts', 'www', 'static', 'assets', 'public', 'health', 'status', 'support', 'help', 'about', 'feedback',
  'arqamiq', 'aq', 'null', 'undefined', 'root', 'system', 'settings', 'webhooks', 'cron', 'upload', 'inst',
]);

const blank = /^[\s​-‍﻿]*$/;
const text = (max: number) => z.string().trim().min(1, 'required').max(max, 'tooLong').refine((v) => !blank.test(v), 'required');
export const optional = <T extends z.ZodType>(schemaOf: T) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schemaOf.optional());

export const profileFields = {
  name: text(100),
  nameBn: optional(text(100)),
  mobile: z
    .string()
    .trim()
    .max(30, 'invalid')
    .transform((v, ctx) => {
      const m = normalizeBdMobile(v);
      if (!m) ctx.addIssue({ code: 'custom', message: 'invalid' });
      return m ?? '';
    }),
  address: text(300),
};

export const customSlug = z.string().trim().toLowerCase().min(3, 'invalid').max(40, 'tooLong')
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'invalid')
  .refine((slug) => !RESERVED_SLUGS.has(slug), 'invalid');

export const institutionType = z.preprocess(
  (v) => (v === undefined || (typeof v === 'string' && v.trim() === '') ? 'madrasah' : v),
  z.enum(INSTITUTION_TYPES, 'invalid'),
);

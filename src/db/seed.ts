import { and, eq } from 'drizzle-orm';
import * as s from './schema';
import type { Db } from './write';

/**
 * What every new institution starts with (CONTEXT section 11). Pure data: names are bilingual (name + name_bn),
 * codes are the stable keys. Ledger accounts are NOT seeded: postEntry provisions them on first use.
 */
export const SEED_FUNDS = [
  { code: 'GF', name: 'General Fund', nameBn: 'সাধারণ তহবিল', isDefault: true, isRestricted: false },
  { code: 'MF', name: 'Miskin Fund', nameBn: 'মিসকিন তহবিল', isDefault: false, isRestricted: true },
  { code: 'FF', name: 'Fatiha Fund', nameBn: 'ফাতিহা তহবিল', isDefault: false, isRestricted: false },
] as const;

interface SeedHead {
  kind: 'income' | 'expense';
  code: string;
  name: string;
  nameBn: string;
  isSystem?: boolean;
  subtypes?: readonly { code: string; name: string; nameBn: string }[];
}

export const SEED_HEADS: readonly SeedHead[] = [
  {
    kind: 'income', code: 'DONATION', name: 'Donation', nameBn: 'চাঁদা/দান',
    subtypes: [
      { code: 'SADAQAH', name: 'Sadaqah', nameBn: 'সাদাকাহ' },
      { code: 'MANNAT', name: 'Mannat', nameBn: 'মান্নত' },
      { code: 'ZAKAT', name: 'Zakat', nameBn: 'যাকাত' },
      { code: 'FITRA', name: 'Fitra', nameBn: 'ফিতরা' },
      { code: 'ONE_TIME', name: 'One-time', nameBn: 'এককালীন' },
    ],
  },
  {
    kind: 'income', code: 'OFFICE_INCOME', name: 'Office income', nameBn: 'অফিস আয়',
    subtypes: [
      { code: 'ADMISSION_FEE', name: 'Admission fee', nameBn: 'ভর্তি ফি' },
      { code: 'REGISTRATION_FEE', name: 'Registration fee', nameBn: 'রেজিস্ট্রেশন ফি' },
      { code: 'EXAM_FEE', name: 'Exam fee', nameBn: 'পরীক্ষা ফি' },
      { code: 'BOOK_SALES', name: 'Books / goods sales', nameBn: 'বই/পণ্য বিক্রয়' },
      { code: 'HOSTEL_FEE', name: 'Hostel fee', nameBn: 'হোস্টেল ফি' },
    ],
  },
  { kind: 'expense', code: 'SALARY', name: 'Salary', nameBn: 'বেতন' },
  { kind: 'expense', code: 'FOOD', name: 'Food', nameBn: 'খাবার' },
  { kind: 'expense', code: 'UTILITIES', name: 'Electricity / gas / water', nameBn: 'বিদ্যুৎ/গ্যাস/পানি' },
  { kind: 'expense', code: 'CONSTRUCTION', name: 'Construction and repair', nameBn: 'নির্মাণ ও মেরামত' },
  { kind: 'expense', code: 'OFFICE_EXPENSE', name: 'Office expense', nameBn: 'অফিস খরচ' },
  { kind: 'expense', code: 'MISKIN_AID', name: 'Miskin assistance', nameBn: 'মিসকিন সহায়তা' },
  // System heads: used by the ledger services (goods and gateway), never by hand.
  { kind: 'income', code: 'GOODS_GAIN', name: 'Gain on goods sold', nameBn: 'পণ্য বিক্রয়ে লাভ', isSystem: true },
  { kind: 'expense', code: 'GOODS_LOSS', name: 'Loss on goods sold', nameBn: 'পণ্য বিক্রয়ে ক্ষতি', isSystem: true },
  { kind: 'expense', code: 'GOODS_DIST', name: 'Goods distributed', nameBn: 'পণ্য বিতরণ', isSystem: true },
  { kind: 'expense', code: 'GATEWAY_FEE', name: 'Payment gateway fee', nameBn: 'গেটওয়ে ফি', isSystem: true },
];

/**
 * Seeds one tenant inside the caller's transaction. Idempotent: every insert is ON CONFLICT DO NOTHING on the
 * natural key, so running it twice (or on a tenant that was partly seeded by an older version) changes nothing
 * that exists and only adds what is missing. Never overwrites a name an admin has edited.
 */
export async function seedTenant(tx: Db, tenantId: string): Promise<void> {
  await tx
    .insert(s.funds)
    .values(SEED_FUNDS.map((f, i) => ({ tenantId, ...f, isSystem: true, sortOrder: i })))
    .onConflictDoNothing();

  // payment_methods has no natural unique key, so "exactly one cash box" is checked here (writers are serialised by withWrite)
  const [cash] = await tx.select({ id: s.paymentMethods.id }).from(s.paymentMethods).where(and(eq(s.paymentMethods.tenantId, tenantId), eq(s.paymentMethods.type, 'cash'))).limit(1);
  if (!cash) await tx.insert(s.paymentMethods).values({ tenantId, type: 'cash', label: 'Cash Box' });

  await tx
    .insert(s.heads)
    .values(SEED_HEADS.map((h, i) => ({ tenantId, kind: h.kind, code: h.code, name: h.name, nameBn: h.nameBn, isSystem: h.isSystem ?? false, scope: 'global' as const, sortOrder: i })))
    .onConflictDoNothing();

  const headRows = await tx.select({ id: s.heads.id, code: s.heads.code }).from(s.heads).where(eq(s.heads.tenantId, tenantId));
  const headId = new Map(headRows.map((h) => [h.code, h.id]));
  const subtypes = SEED_HEADS.flatMap((h) =>
    (h.subtypes ?? []).map((st, i) => ({ tenantId, headId: headId.get(h.code)!, code: st.code, name: st.name, nameBn: st.nameBn, sortOrder: i })),
  );
  if (subtypes.length) await tx.insert(s.headSubtypes).values(subtypes).onConflictDoNothing();
}

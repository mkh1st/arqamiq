export const INSTITUTION_TYPES = [
  'madrasah',
  'mosque',
  'school',
  'orphanage',
  'shop',
  'club',
  'committee',
  'personal',
] as const;

export type InstitutionType = (typeof INSTITUTION_TYPES)[number];

export const MODULE_KEYS = ['donors', 'pledges', 'goods', 'loans', 'transfers', 'online_pay'] as const;

export type TenantModuleKey = (typeof MODULE_KEYS)[number];

export type TenantModules = Record<TenantModuleKey, boolean>;

export const ALL_MODULES_ENABLED: TenantModules = {
  donors: true,
  pledges: true,
  goods: true,
  loans: true,
  transfers: true,
  online_pay: true,
};

export interface SeedFundSpec {
  readonly code: string;
  readonly name: string;
  readonly nameBn: string;
  readonly isDefault: boolean;
  readonly isRestricted: boolean;
}

export interface SeedSubtypeSpec {
  readonly code: string;
  readonly name: string;
  readonly nameBn: string;
}

export interface SeedHeadSpec {
  readonly kind: 'income' | 'expense';
  readonly code: string;
  readonly name: string;
  readonly nameBn: string;
  readonly isSystem?: boolean;
  readonly subtypes?: readonly SeedSubtypeSpec[];
}

export interface InstitutionPreset {
  readonly type: InstitutionType;
  readonly label: { readonly en: string; readonly bn: string };
  readonly funds: readonly SeedFundSpec[];
  readonly heads: readonly SeedHeadSpec[];
  readonly modules: TenantModules;
}

const MADRASAH_ORPHANAGE_FUNDS: readonly SeedFundSpec[] = [
  { code: 'GF', name: 'General Fund', nameBn: 'সাধারণ তহবিল', isDefault: true, isRestricted: false },
  { code: 'MF', name: 'Miskin Fund', nameBn: 'মিসকিন তহবিল', isDefault: false, isRestricted: true },
  { code: 'FF', name: 'Fatiha Fund', nameBn: 'ফাতিহা তহবিল', isDefault: false, isRestricted: false },
];

const CHARITY_DONATION_SUBTYPES: readonly SeedSubtypeSpec[] = [
  { code: 'SADAQAH', name: 'Sadaqah', nameBn: 'সাদাকাহ' },
  { code: 'MANNAT', name: 'Mannat', nameBn: 'মান্নত' },
  { code: 'ZAKAT', name: 'Zakat', nameBn: 'যাকাত' },
  { code: 'FITRA', name: 'Fitra', nameBn: 'ফিতরা' },
  { code: 'ONE_TIME', name: 'One-time', nameBn: 'এককালীন' },
];

export const INSTITUTION_PRESETS: Record<InstitutionType, InstitutionPreset> = {
  madrasah: {
    type: 'madrasah',
    label: { en: 'Madrasah', bn: 'মাদরাসা' },
    funds: MADRASAH_ORPHANAGE_FUNDS,
    heads: [
      {
        kind: 'income',
        code: 'DONATION',
        name: 'Donation',
        nameBn: 'চাঁদা/দান',
        subtypes: CHARITY_DONATION_SUBTYPES,
      },
      {
        kind: 'income',
        code: 'OFFICE_INCOME',
        name: 'Office income',
        nameBn: 'অফিস আয়',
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
    ],
    modules: { ...ALL_MODULES_ENABLED },
  },

  mosque: {
    type: 'mosque',
    label: { en: 'Mosque', bn: 'মসজিদ' },
    funds: [
      { code: 'GF', name: 'General Fund', nameBn: 'সাধারণ তহবিল', isDefault: true, isRestricted: false },
      { code: 'MF', name: 'Miskin Fund', nameBn: 'মিসকিন তহবিল', isDefault: false, isRestricted: true },
      { code: 'DF', name: 'Development Fund', nameBn: 'উন্নয়ন তহবিল', isDefault: false, isRestricted: false },
    ],
    heads: [
      { kind: 'income', code: 'JUMMAH', name: 'Jummah collection', nameBn: 'জুমার দান' },
      {
        kind: 'income',
        code: 'DONATION',
        name: 'Donation',
        nameBn: 'চাঁদা/দান',
        subtypes: CHARITY_DONATION_SUBTYPES,
      },
      { kind: 'income', code: 'RENTAL', name: 'Shop / property rent', nameBn: 'দোকান/সম্পত্তি ভাড়া' },
      { kind: 'expense', code: 'SALARY', name: 'Imam & staff salary', nameBn: 'ইমাম ও কর্মচারী বেতন' },
      { kind: 'expense', code: 'UTILITIES', name: 'Electricity / gas / water', nameBn: 'বিদ্যুৎ/গ্যাস/পানি' },
      { kind: 'expense', code: 'CONSTRUCTION', name: 'Construction and repair', nameBn: 'নির্মাণ ও মেরামত' },
      { kind: 'expense', code: 'OFFICE_EXPENSE', name: 'Office & mosque expense', nameBn: 'অফিস ও মসজিদ খরচ' },
      { kind: 'expense', code: 'MISKIN_AID', name: 'Miskin assistance', nameBn: 'মিসকিন সহায়তা' },
    ],
    modules: {
      donors: true,
      pledges: true,
      goods: true,
      loans: false,
      transfers: true,
      online_pay: true,
    },
  },

  school: {
    type: 'school',
    label: { en: 'School / College', bn: 'স্কুল / কলেজ' },
    funds: [
      { code: 'GF', name: 'General Fund', nameBn: 'সাধারণ তহবিল', isDefault: true, isRestricted: false },
      { code: 'SF', name: 'Scholarship Fund', nameBn: 'বৃত্তি তহবিল', isDefault: false, isRestricted: false },
      { code: 'DF', name: 'Development Fund', nameBn: 'উন্নয়ন তহবিল', isDefault: false, isRestricted: false },
    ],
    heads: [
      {
        kind: 'income',
        code: 'TUITION_FEE',
        name: 'Tuition & fees',
        nameBn: 'বেতন ও ফি',
        subtypes: [
          { code: 'ADMISSION_FEE', name: 'Admission fee', nameBn: 'ভর্তি ফি' },
          { code: 'MONTHLY_FEE', name: 'Monthly tuition', nameBn: 'মাসিক বেতন' },
          { code: 'EXAM_FEE', name: 'Exam fee', nameBn: 'পরীক্ষা ফি' },
          { code: 'REGISTRATION_FEE', name: 'Registration fee', nameBn: 'রেজিস্ট্রেশন ফি' },
        ],
      },
      {
        kind: 'income',
        code: 'DONATION',
        name: 'Grants & donations',
        nameBn: 'অনুদান ও চাঁদা',
        subtypes: [
          { code: 'GOVT_GRANT', name: 'Government grant', nameBn: 'সরকারি অনুদান' },
          { code: 'ONE_TIME', name: 'One-time', nameBn: 'এককালীন' },
        ],
      },
      { kind: 'income', code: 'BOOK_SALES', name: 'Books & stationery', nameBn: 'বই ও খাতা বিক্রয়' },
      { kind: 'expense', code: 'SALARY', name: 'Teacher & staff salary', nameBn: 'শিক্ষক-কর্মচারী বেতন' },
      { kind: 'expense', code: 'UTILITIES', name: 'Electricity / gas / water', nameBn: 'বিদ্যুৎ/গ্যাস/পানি' },
      { kind: 'expense', code: 'LAB_SUPPLIES', name: 'Classroom & lab supplies', nameBn: 'শ্রেণিকক্ষ ও ল্যাব সামগ্রী' },
      { kind: 'expense', code: 'CONSTRUCTION', name: 'Building & repair', nameBn: 'ভবন ও মেরামত' },
      { kind: 'expense', code: 'OFFICE_EXPENSE', name: 'Office expense', nameBn: 'অফিস খরচ' },
      { kind: 'expense', code: 'SCHOLARSHIP', name: 'Student scholarship', nameBn: 'ছাত্রবৃত্তি' },
    ],
    modules: {
      donors: true,
      pledges: true,
      goods: false,
      loans: true,
      transfers: true,
      online_pay: true,
    },
  },

  orphanage: {
    type: 'orphanage',
    label: { en: 'Orphanage', bn: 'এতিমখানা' },
    funds: MADRASAH_ORPHANAGE_FUNDS,
    heads: [
      {
        kind: 'income',
        code: 'DONATION',
        name: 'Donation',
        nameBn: 'চাঁদা ও দান',
        subtypes: [
          ...CHARITY_DONATION_SUBTYPES,
          { code: 'SPONSORSHIP', name: 'Orphan sponsorship', nameBn: 'এতিম স্পন্সরশিপ' },
        ],
      },
      {
        kind: 'income',
        code: 'OFFICE_INCOME',
        name: 'Grants & other income',
        nameBn: 'অনুদান ও অন্যান্য আয়',
        subtypes: [
          { code: 'GOVT_GRANT', name: 'Government grant', nameBn: 'সরকারি অনুদান' },
          { code: 'BOOK_SALES', name: 'Goods sales', nameBn: 'পণ্য বিক্রয়' },
        ],
      },
      { kind: 'expense', code: 'SALARY', name: 'Staff salary', nameBn: 'বেতন' },
      { kind: 'expense', code: 'FOOD', name: 'Food & boarding', nameBn: 'খাবার ও আবাসন' },
      { kind: 'expense', code: 'EDUCATION', name: 'Education & clothing', nameBn: 'শিক্ষা ও পোশাক' },
      { kind: 'expense', code: 'MEDICAL', name: 'Medical care', nameBn: 'চিকিৎসা' },
      { kind: 'expense', code: 'UTILITIES', name: 'Electricity / gas / water', nameBn: 'বিদ্যুৎ/গ্যাস/পানি' },
      { kind: 'expense', code: 'CONSTRUCTION', name: 'Construction and repair', nameBn: 'নির্মাণ ও মেরামত' },
      { kind: 'expense', code: 'OFFICE_EXPENSE', name: 'Office expense', nameBn: 'অফিস খরচ' },
      { kind: 'expense', code: 'MISKIN_AID', name: 'Orphan & miskin aid', nameBn: 'এতিম ও মিসকিন সহায়তা' },
    ],
    modules: { ...ALL_MODULES_ENABLED },
  },

  shop: {
    type: 'shop',
    label: { en: 'Shop / Business', bn: 'দোকান / ব্যবসা' },
    funds: [
      { code: 'BIZ', name: 'Business Fund', nameBn: 'ব্যবসা তহবিল', isDefault: true, isRestricted: false },
    ],
    heads: [
      {
        kind: 'income',
        code: 'SALES',
        name: 'Sales',
        nameBn: 'বিক্রয়',
        subtypes: [
          { code: 'CASH_SALE', name: 'Cash sale', nameBn: 'নগদ বিক্রয়' },
          { code: 'CREDIT_COLLECTION', name: 'Due collection', nameBn: 'বাকি আদায়' },
        ],
      },
      { kind: 'income', code: 'SERVICE_INCOME', name: 'Service income', nameBn: 'সেবা আয়' },
      { kind: 'income', code: 'OTHER_INCOME', name: 'Other income', nameBn: 'অন্যান্য আয়' },
      { kind: 'expense', code: 'PURCHASE', name: 'Stock purchase', nameBn: 'মালামাল ক্রয়' },
      { kind: 'expense', code: 'SALARY', name: 'Staff salary', nameBn: 'কর্মচারী বেতন' },
      { kind: 'expense', code: 'RENT', name: 'Shop rent', nameBn: 'দোকান ভাড়া' },
      { kind: 'expense', code: 'UTILITIES', name: 'Electricity & utilities', nameBn: 'বিদ্যুৎ ও অন্যান্য বিল' },
      { kind: 'expense', code: 'TRANSPORT', name: 'Transport & delivery', nameBn: 'পরিবহন খরচ' },
      { kind: 'expense', code: 'OTHER_EXPENSE', name: 'Other expense', nameBn: 'অন্যান্য খরচ' },
    ],
    modules: {
      donors: false,
      pledges: false,
      goods: false,
      loans: true,
      transfers: false,
      online_pay: true,
    },
  },

  club: {
    type: 'club',
    label: { en: 'Club / Association', bn: 'ক্লাব / সমিতি' },
    funds: [
      { code: 'GF', name: 'General Fund', nameBn: 'সাধারণ তহবিল', isDefault: true, isRestricted: false },
      { code: 'EF', name: 'Event Fund', nameBn: 'অনুষ্ঠান তহবিল', isDefault: false, isRestricted: false },
    ],
    heads: [
      {
        kind: 'income',
        code: 'MEMBERSHIP_FEE',
        name: 'Membership fee',
        nameBn: 'সদস্য চাঁদা',
        subtypes: [
          { code: 'MONTHLY_DUES', name: 'Monthly dues', nameBn: 'মাসিক চাঁদা' },
          { code: 'ADMISSION_FEE', name: 'Admission fee', nameBn: 'ভর্তি ফি' },
          { code: 'ANNUAL_FEE', name: 'Annual fee', nameBn: 'বার্ষিক ফি' },
        ],
      },
      { kind: 'income', code: 'SPONSORSHIP', name: 'Sponsorship & grants', nameBn: 'স্পন্সর ও অনুদান' },
      { kind: 'income', code: 'OTHER_INCOME', name: 'Other income', nameBn: 'অন্যান্য আয়' },
      { kind: 'expense', code: 'EVENT_EXPENSE', name: 'Events & programs', nameBn: 'অনুষ্ঠান ও কর্মসূচি' },
      { kind: 'expense', code: 'RENT', name: 'Club rent', nameBn: 'ক্লাব ভাড়া' },
      { kind: 'expense', code: 'UTILITIES', name: 'Utilities', nameBn: 'বিদ্যুৎ ও বিল' },
      { kind: 'expense', code: 'WELFARE', name: 'Member welfare', nameBn: 'সদস্য কল্যাণ' },
      { kind: 'expense', code: 'OFFICE_EXPENSE', name: 'Office expense', nameBn: 'অফিস খরচ' },
    ],
    modules: {
      donors: true,
      pledges: true,
      goods: false,
      loans: false,
      transfers: true,
      online_pay: true,
    },
  },

  committee: {
    type: 'committee',
    label: { en: 'Committee / Welfare', bn: 'কমিটি / কল্যাণ সমিতি' },
    funds: [
      { code: 'GF', name: 'General Fund', nameBn: 'সাধারণ তহবিল', isDefault: true, isRestricted: false },
      { code: 'WF', name: 'Welfare Fund', nameBn: 'কল্যাণ ও ত্রাণ তহবিল', isDefault: false, isRestricted: true },
    ],
    heads: [
      {
        kind: 'income',
        code: 'MEMBER_CONTRIB',
        name: 'Member contribution',
        nameBn: 'সদস্য চাঁদা',
        subtypes: [
          { code: 'MONTHLY_CONTRIB', name: 'Monthly contribution', nameBn: 'মাসিক চাঁদা' },
          { code: 'SPECIAL_LEVY', name: 'Special collection', nameBn: 'বিশেষ সংগ্রহ' },
        ],
      },
      {
        kind: 'income',
        code: 'DONATION',
        name: 'Donation',
        nameBn: 'দান ও অনুদান',
        subtypes: [
          { code: 'ZAKAT', name: 'Zakat', nameBn: 'যাকাত' },
          { code: 'SADAQAH', name: 'Sadaqah', nameBn: 'সাদাকাহ' },
          { code: 'ONE_TIME', name: 'One-time', nameBn: 'এককালীন' },
        ],
      },
      { kind: 'expense', code: 'RELIEF_AID', name: 'Relief & assistance', nameBn: 'ত্রাণ ও সহায়তা' },
      { kind: 'expense', code: 'EVENT_EXPENSE', name: 'Meetings & programs', nameBn: 'সভা ও অনুষ্ঠান' },
      { kind: 'expense', code: 'UTILITIES', name: 'Utilities', nameBn: 'বিদ্যুৎ ও বিল' },
      { kind: 'expense', code: 'OFFICE_EXPENSE', name: 'Office expense', nameBn: 'অফিস খরচ' },
    ],
    modules: { ...ALL_MODULES_ENABLED },
  },

  personal: {
    type: 'personal',
    label: { en: 'Personal / Family', bn: 'ব্যক্তিগত / পারিবারিক' },
    funds: [
      { code: 'PF', name: 'Personal Fund', nameBn: 'ব্যক্তিগত তহবিল', isDefault: true, isRestricted: false },
    ],
    heads: [
      { kind: 'income', code: 'SALARY_INCOME', name: 'Salary', nameBn: 'বেতন ও আয়' },
      { kind: 'income', code: 'BUSINESS_INCOME', name: 'Business / freelance', nameBn: 'ব্যবসা / অন্যান্য আয়' },
      { kind: 'income', code: 'OTHER_INCOME', name: 'Other receipts', nameBn: 'অন্যান্য প্রাপ্তি' },
      { kind: 'expense', code: 'GROCERIES', name: 'Food & groceries', nameBn: 'বাজার ও খাবার' },
      { kind: 'expense', code: 'RENT', name: 'House rent', nameBn: 'বাড়ি ভাড়া' },
      { kind: 'expense', code: 'UTILITIES', name: 'Bills & utilities', nameBn: 'বিল ও ইউটিলিটি' },
      { kind: 'expense', code: 'TRANSPORT', name: 'Transport', nameBn: 'যাতায়াত' },
      { kind: 'expense', code: 'MEDICAL', name: 'Medical', nameBn: 'চিকিৎসা' },
      { kind: 'expense', code: 'FAMILY', name: 'Family & education', nameBn: 'পরিবার ও শিক্ষা' },
      { kind: 'expense', code: 'OTHER_EXPENSE', name: 'Other expense', nameBn: 'অন্যান্য খরচ' },
    ],
    modules: {
      donors: false,
      pledges: false,
      goods: false,
      loans: true,
      transfers: false,
      online_pay: false,
    },
  },
};

/**
 * Resolves enabled modules from `tenants.settings`.
 * When `settings.modules` is absent (existing tenants created before presets), all modules default to enabled.
 */
export function resolveTenantModules(settings: unknown): TenantModules {
  const raw =
    settings && typeof settings === 'object' && 'modules' in settings
      ? (settings as { modules?: unknown }).modules
      : undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...ALL_MODULES_ENABLED };
  }
  const obj = raw as Record<string, unknown>;
  return {
    donors: typeof obj.donors === 'boolean' ? obj.donors : true,
    pledges: typeof obj.pledges === 'boolean' ? obj.pledges : true,
    goods: typeof obj.goods === 'boolean' ? obj.goods : true,
    loans: typeof obj.loans === 'boolean' ? obj.loans : true,
    transfers: typeof obj.transfers === 'boolean' ? obj.transfers : true,
    online_pay: typeof obj.online_pay === 'boolean' ? obj.online_pay : true,
  };
}

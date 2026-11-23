import type { Locale } from './money';

// Master data is bilingual where users type names: `name` (whatever they typed, required) plus an
// optional `name_bn`. Bangla UI prefers name_bn; English UI always shows name (AGENT_SKILLS section 2).
const blank = (s?: string | null) => !s || /^[\s​-‍﻿]*$/.test(s);

export function displayName(row: { name: string; nameBn?: string | null }, locale: Locale): string {
  return (locale === 'bn' && !blank(row.nameBn) ? row.nameBn! : row.name).trim();
}

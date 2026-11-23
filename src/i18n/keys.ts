// Checks that bn.json and en.json describe the same messages (AGENT_SKILLS section 2: "CI fails on missing keys").
export type Messages = { [key: string]: string | Messages };

export function flattenMessages(m: Messages, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(m)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') out[key] = v;
    else Object.assign(out, flattenMessages(v, key));
  }
  return out;
}

// ICU arguments: "{name}", "{count, plural, ...}". "{# items}" inside a plural branch is not an argument.
const args = (s: string) => [...new Set([...s.matchAll(/\{\s*([A-Za-z_]\w*)\s*[,}]/g)].map((m) => m[1]!))].sort().join(',');
const blank = (s: string) => /^[\s​-‍﻿]*$/.test(s);

export interface MessageDiff {
  missing: string[]; // in base, absent from other
  extra: string[]; // in other, absent from base
  placeholderMismatch: string[]; // shared key, different ICU arguments
  empty: string[]; // blank text in other
}

export function diffMessages(base: Messages, other: Messages): MessageDiff {
  const a = flattenMessages(base);
  const b = flattenMessages(other);
  return {
    missing: Object.keys(a).filter((k) => !(k in b)),
    extra: Object.keys(b).filter((k) => !(k in a)),
    placeholderMismatch: Object.keys(a).filter((k) => k in b && args(a[k]!) !== args(b[k]!)),
    empty: Object.keys(b).filter((k) => blank(b[k]!)),
  };
}

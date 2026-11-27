/**
 * Unicode whitespace trim helper matching `src/db/ws.ts` (`WS_SQL`) code point for code point.
 * Kept dependency-free so client forms never bundle Zod just to trim input text.
 */
const WS_EDGE =
  /^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u3000\uFEFF]+|[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u3000\uFEFF]+$/g;

export function trimText(s: string): string {
  return s.replace(WS_EDGE, '');
}

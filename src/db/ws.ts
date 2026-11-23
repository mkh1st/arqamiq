// Characters that must not count as "text" in minimum-length rules (reasons, notes).
// SQLite trim() strips only spaces by default, so tab/LF/CR, NBSP, zero-width and other Unicode
// spaces were passing as content. This list is mirrored literally in src/db/triggers.sql;
// scripts/ledger-smoke.ts asserts the two stay identical.
const CODES = [
  9, 10, 11, 12, 13, 133, 160, 5760,
  8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8203, 8204, 8205,
  8232, 8233, 8239, 8287, 12288, 65279,
];
export const WS_SQL = `' ' || ${CODES.map((c) => `char(${c})`).join(' || ')}`;

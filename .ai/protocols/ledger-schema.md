# Ledger schema (`.ai/ledger.json`, v2.0)

The ledger is the single source of truth for **what is next**. It is plain JSON so any agent can read it; write it through `node .ai/trigger-ledger-update.cjs` whenever possible (the script validates before writing and writes atomically).

## Top level
| Key | Type | Meaning |
|---|---|---|
| `project` | string | project name (used in the session announcement) |
| `stack` | string | one-line stack summary |
| `current_phase` | string | phase of the current step, e.g. `"P0"` |
| `current_task` | object | `{id, title, details, next_action, files[], notes[]}` — mirror of the item with `next: true` (maintained by the script) |
| `meta` | object | version, dates, paths, change summary |
| `agent_protocol` | string[] | the loop, in short (full text: `AGENTS.md` / `AGENT_SKILLS.md §0`) |
| `status_values` | string[] | `todo`, `in_progress`, `blocked`, `done` |
| `platform_facts` | object | verified facts about the Next.js / Turso / Drizzle / Vercel platform |
| `global_definition_of_done` | string[] | applies to every step |
| `phases` | object | `P0 … P13` → name |
| `decisions` | object[] | ADR log `{id, date, title, why}` — append only |
| `change_requests` | object[] | `{id, date, status: open|accepted|rejected|done, title, detail, raised_by_step?}` — append only |
| `open_questions_ref` | string | where business open questions live |
| `todo` | object[] | **the steps, in execution order** (below) |
| `last_saved` | ISO string | set by the script on every write |
| `last_full_progress_save` | ISO string | set when `progress.md` gets a block |

## `todo[]` item
| Key | Type | Rule |
|---|---|---|
| `id` | string | `P<phase>-S<nn>`, unique, never renamed |
| `phase` | string | `P0` … `P13` |
| `title` | string | short imperative title (used in the commit message) |
| `done` | boolean | `true` only when every acceptance check and the security gate passed |
| `next` | boolean | exactly **one** not-done item has `true` (script-maintained) |
| `status` | string | `todo` / `in_progress` / `blocked` / `done` — must agree with `done` |
| `depends_on` | string[] | ids that must be `done` first; always earlier in the list |
| `refs` | string[] | spec sections to read, e.g. `"§24.2 → .ai/spec/07-security.md"` |
| `goal` | string | why the step exists / what is true afterwards |
| `actions` | string[] | ordered instructions |
| `files` | string[] | files to create/modify (globs allowed) |
| `acceptance` | string[] | checks that must pass |
| `security` | string[] | step-specific security checks (in addition to §24.17) |
| `risk` | string | `routine` / `sensitive` / `critical` — how much damage a mistake does (money, state, auth, isolation, files, sync, licence = critical) |
| `review` | string | `none` / `recommended` / `required` — critical ⇒ `required`, sensitive ⇒ `recommended` or `required` (for steps not yet done) |
| `pitfalls` | string[] | mistakes already made or likely in this step; mandatory for sensitive/critical steps |
| `review_focus` | string[] | what the reviewer will check; mandatory when `review` ≠ `none` |
| `verify` | string[] | extra commands/checks beyond `npm run typecheck`, `npm run lint`, `npm run test:ledger`, and `npm run verify` |
| `review_state` | string | set by the script: `pending` (after `--complete` of a reviewed step or `--flag`), `passed` / `fixed` (by `--review-pass` / `--review-fixed`) |
| `completed_at` | ISO string \| null | set by `--complete` |
| `notes` | string[] | timestamped notes: think-first plan, deviations, gate result, follow-ups |

## Invariants (checked by `--validate` and before every script write)
1. Ids unique; every `depends_on` id exists and appears earlier in `todo`.
2. `status` ∈ status_values and (`status == "done"`) ⇔ `done == true`.
3. Exactly one not-done item has `next: true`; no done item has `next: true`.
4. Every step has a valid `risk` and `review`; a done step with `review` ≠ `none` has a `review_state`; `review_state` only holds the three values above.
5. Items are never deleted or reordered. New items are appended at the end of their phase with the next free number (e.g. `P4-S08`) and must not be depended on by earlier items.

## Adding a step (when the user asks for new scope or a big out-of-plan change)
Copy an existing item, give it the next free id in its phase, insert it **after the last item of that phase**, fill all keys, `done: false`, `next: false`, `status: "todo"`, then run `node .ai/trigger-ledger-update.cjs --validate`. Small out-of-plan fixes are not new steps — add a note to the current step instead.

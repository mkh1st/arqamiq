## During a Session

### After every task `done: true` flip — auto-update ledger.json

The moment any todo item changes from `done: false` to `done: true`:

1. Update the item in memory.
2. Update `current_phase` and `current_task` to point to the next `done: false` item, mark it `next: true`.
3. Call:
   ```bash
   node .ai/trigger-ledger-update.cjs --task-done
   ```
   The script reads agent state from stdin/args (see Section 4) and writes `ledger.json` atomically. **This is cheap** — pure JSON, no token-heavy summaries. Always do it.

### `.ai/progress.md` writes happen ONLY on user command

- "save progress" / "save ledger" / "save memory" / "update progress" / "log progress" / similar
- Run:
  ```bash
  node .ai/trigger-ledger-update.cjs --append-progress \
    --notes="What was built, decisions made, gotchas" \
    --files="path1.ts,path2.ts"
  ```
- The script appends a timestamped block to `progress.md` AND syncs `ledger.json`. Detail-heavy, but only on command.

### Out-of-band changes (quick error fixes, micro-features not on todo)

If you do something outside the todo list — small bug fix, dependency update, config tweak — add a one-line note to the current todo item's `notes` array in `ledger.json`. Do not invent new phases. Do not shift `current_phase`. 

But if new changes or out of todo task(s) is/are a big changes, feature, or need to do in many phases, then add them too in todo list, and rearrange ledger by yourself how you understand better. 

## Context window pressure

- At **95%**: stop the current task. Print:
  ```text
  ⚠️ Context 95% — paused. To save and exit, the user should run:
  node .ai/trigger-ledger-update.cjs --append-progress --notes="<one-line>"
  📝 Suggested notes: [one sentence — agent fills in dynamically]
  ```
  Then wait.

- At **99%**: stop. Do not run anything. Print:
  ```text
  ⚠️ Context 99% — save manually:
  node .ai/trigger-ledger-update.cjs --append-progress
  ```

## Fresh Project Bootstrap

This is a new project. The agent's job on the first session is to **bootstrap the structure** so every later session has a clean starting point.

Steps:

1. Identify phases from (in priority order):
   - User instruction in chat
   - `.ai/AGENT_SKILLS.md` or any `SKILL.md` (in root) if present
   - `.ai/CONTEXT.md` if present
   - `.ai/progress.md` if present and see `CONTEXT.md` or `AGENT_SKILLS.md` for what to do and what is done in progress.
   - Project observation (`package.json`, file structure, and recent user instructions in this conversation etc.)

3. Create `.ai/ledger.json` with the schema in `.ai/protocols/ledger-schema.md`, populated with all detected todo items, `current_phase: 1`, first task marked `next: true`.
4. Run `node .ai/trigger-ledger-update.cjs --init` to verify the schema is valid and to seed `.ai/progress.md` with a starter header.
5. Announce: `📋 Bootstrap complete — N phases detected. Starting task 1.`
6. Begin work.

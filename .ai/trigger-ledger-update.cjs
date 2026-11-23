#!/usr/bin/env node
/* ================================================================
   .ai/trigger-ledger-update.cjs
   Universal AI-agent ledger updater.
   Single source of truth: .ai/ledger.json
   Append-only history:    .ai/progress.md
   ================================================================ */

'use strict';
const fs           = require('fs');
const path         = require('path');
const { execSync } = require('child_process');

// ── Paths ─────────────────────────────────────────────────────────
const projectDir = process.env.AI_PROJECT_DIR
                || process.env.CLAUDE_PROJECT_DIR
                || process.env.ANTIGRAVITY_PROJECT_DIR
                || process.cwd();

const aiDir       = path.join(projectDir, '.ai');
const ledgerPath  = path.join(aiDir, 'ledger.json');
const progressPath = path.join(aiDir, 'progress.md');
const contextPath = path.join(aiDir, 'context.md');

// ── Parse CLI args ────────────────────────────────────────────────
const args = {};
const flags = new Set();
process.argv.slice(2).forEach(arg => {
  const m = arg.match(/^--([^=]+)=(.*)$/s);
  if (m) {
    args[m[1].toLowerCase()] = m[2];
  } else if (arg.startsWith('--')) {
    flags.add(arg.slice(2).toLowerCase());
  }
});

// ── Helpers ───────────────────────────────────────────────────────
function now() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function nowHuman() {
  return new Date().toISOString().replace('T', ' ').substring(0, 16) + ' UTC';
}

function ensureAiDir() {
  if (!fs.existsSync(aiDir)) fs.mkdirSync(aiDir, { recursive: true });
}

function readLedger() {
  if (!fs.existsSync(ledgerPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  } catch (e) {
    console.error(`❌ Failed to parse ledger.json: ${e.message}`);
    process.exit(1);
  }
}

function writeLedger(ledger) {
  ledger.last_saved = now();
  const json = JSON.stringify(ledger, null, 2);
  fs.writeFileSync(ledgerPath, json + '\n');
}

function validateLedger(l) {
  if (!l || typeof l !== 'object') return 'ledger is not an object';
  if (typeof l.project !== 'string' || !l.project) return 'project must be a non-empty string';
  if (!Array.isArray(l.todo)) return 'todo must be an array';
  let nextCount = 0;
  for (const item of l.todo) {
    if (typeof item.title !== 'string') return 'each todo item needs a title';
    if (typeof item.done !== 'boolean') return `todo "${item.title}": done must be boolean (not "${item.done}")`;
    if (item.next === true) nextCount++;
  }
  const remaining = l.todo.filter(t => !t.done);
  if (remaining.length > 0 && nextCount !== 1) {
    return `exactly one todo item should have next:true (found ${nextCount})`;
  }
  // Schema v2 invariants (.ai/protocols/ledger-schema.md) — only for items that carry an id.
  const statuses = l.status_values || ['todo', 'in_progress', 'blocked', 'done'];
  const seen = new Set();
  for (const item of l.todo) {
    if (!item.id) continue;
    const at = `todo "${item.id}"`;
    if (seen.has(item.id)) return `${at}: duplicate id`;
    for (const dep of item.depends_on || []) {
      if (!seen.has(dep)) return `${at}: depends_on "${dep}" must exist earlier in todo`;
    }
    seen.add(item.id);
    if (!statuses.includes(item.status)) return `${at}: invalid status "${item.status}"`;
    if ((item.status === 'done') !== item.done) return `${at}: status and done disagree`;
    if (item.done && item.next) return `${at}: a done item cannot be next`;
    if (!['routine', 'sensitive', 'critical'].includes(item.risk)) return `${at}: invalid risk`;
    if (!['none', 'recommended', 'required'].includes(item.review)) return `${at}: invalid review`;
    if (item.risk === 'critical' && !item.done && item.review !== 'required') return `${at}: critical needs review "required"`;
    if (item.risk !== 'routine' && !(item.pitfalls || []).length) return `${at}: sensitive/critical needs pitfalls`;
    if (item.review !== 'none' && !(item.review_focus || []).length) return `${at}: review needs review_focus`;
    if (item.done && item.review !== 'none' && !item.review_state) return `${at}: done + reviewed needs review_state`;
    if (item.review_state && !['pending', 'passed', 'fixed'].includes(item.review_state)) return `${at}: invalid review_state`;
  }
  return null;
}

function gitChangedFilesSince(sinceIso) {
  try {
    execSync('git rev-parse --git-dir', { cwd: projectDir, stdio: 'pipe' });
  } catch (_) {
    return [];
  }
  try {
    const logRaw = execSync(
      `git log --since="${sinceIso}" --name-status --pretty=format:"" --diff-filter=ACDMR`,
      { cwd: projectDir, stdio: 'pipe' }
    ).toString().trim();
    const labelMap = { A: 'created', M: 'modified', D: 'deleted', C: 'copied', R: 'renamed' };
    const fileMap = new Map();
    logRaw.split('\n').forEach(line => {
      const parts = line.trim().split('\t');
      const status = parts[0]?.[0]?.toUpperCase();
      const file = parts[parts.length - 1];
      if (!file || !status || !labelMap[status]) return;
      if (file.startsWith('.ai/') || file.startsWith('.claude/') || file.startsWith('.antigravity/')) return;
      fileMap.set(file, labelMap[status]);
    });
    const statusRaw = execSync('git status --porcelain', { cwd: projectDir, stdio: 'pipe' }).toString().trim();
    statusRaw.split('\n').forEach(line => {
      if (!line.trim()) return;
      const code = line.substring(0, 2).trim();
      const file = line.substring(3).trim().replace(/^"(.*)"$/, '$1');
      if (!file) return;
      if (file.startsWith('.ai/') || file.startsWith('.claude/') || file.startsWith('.antigravity/')) return;
      if (fileMap.has(file)) return;
      const label = code === '??' ? 'untracked'
                  : code.includes('M') ? 'modified (unstaged)'
                  : code.includes('A') ? 'staged'
                  : code.includes('D') ? 'deleted' : 'changed';
      fileMap.set(file, label);
    });
    return [...fileMap.entries()].map(([f, l]) => ({ file: f, status: l }));
  } catch (_) {
    return [];
  }
}

function ensureProgressStarter(ledger) {
  const expectedHeader = `# Progress Log — ${ledger.project}

This file is an append-only history. The live state is in \`ledger.json\`.
Detail blocks are added when an AI agent runs:

\`\`\`
node .ai/trigger-ledger-update.cjs --append-progress --notes="..."
\`\`\`

---
`;
  if (!fs.existsSync(progressPath)) {
    fs.writeFileSync(progressPath, expectedHeader);
    return;
  }
  // Update header if project name changed and no blocks appended yet
  const current = fs.readFileSync(progressPath, 'utf8');
  const blocksStart = current.indexOf('\n## ');
  if (blocksStart === -1) {
    // No blocks yet — safe to rewrite header
    fs.writeFileSync(progressPath, expectedHeader);
  }
}

function appendProgressBlock({ ledger, notes, files }) {
  ensureProgressStarter(ledger);
  const task = ledger.current_task || {};
  const phase = ledger.current_phase;
  const filesList = files && files.length
    ? files.map(f => `- \`${f.file || f}\`${f.status ? ` — ${f.status}` : ''}`).join('\n')
    : '- No tracked file changes detected.';

  const block = `
## ${nowHuman()} — Phase ${phase}: ${task.title || 'task'}

**Status**: ${task.done ? '✅ done' : '🔄 in progress'}
**Next action**: ${task.next_action || '—'}

### Notes
${notes || '- (no notes provided)'}

### Files changed
${filesList}

---
`;
  fs.appendFileSync(progressPath, block);
}

// ═════════════════════════════════════════════════════════════════
// MODE: --init   (bootstrap a fresh project)
// ═════════════════════════════════════════════════════════════════
if (flags.has('init')) {
  ensureAiDir();
  if (fs.existsSync(ledgerPath)) {
    console.log('ℹ️  ledger.json already exists — leaving it alone.');
  } else {
    const stub = {
      project: 'Untitled Project',
      stack: '',
      current_phase: 1,
      current_task: {
        title: 'Define first task',
        details: 'Replace this with the first real task',
        next_action: 'Edit .ai/ledger.json to fill in real todo items',
        files: [],
        notes: []
      },
      todo: [
        { phase: 1, title: 'Define first task', details: 'Replace me', done: false, next: true }
      ],
      last_saved: now(),
      last_full_progress_save: null
    };
    writeLedger(stub);
    console.log('✅ Created .ai/ledger.json with stub schema. Edit it to fill in your phases.');
  }

  if (!fs.existsSync(contextPath)) {
    fs.writeFileSync(contextPath, `# Project Context

**Project**: (name)
**Goal**: (one paragraph)
**Stack**: (technologies)
**Conventions**: (code style, folder layout, naming)
**Constraints**: (anything important — performance, compatibility, deadlines)

(Keep this file under 50 lines. It's read at every session start.)
`);
    console.log('✅ Created .ai/context.md template.');
  }

  ensureProgressStarter(readLedger() || { project: 'Untitled Project' });
  console.log('✅ Created .ai/progress.md starter.');
  console.log('\nNext: open .ai/context.md and .ai/ledger.json to fill in real values.');
  process.exit(0);
}

// ═════════════════════════════════════════════════════════════════
// MODE: --task-done   (cheap auto-save after a todo flips to done)
// ═════════════════════════════════════════════════════════════════
if (flags.has('task-done')) {
  const ledger = readLedger();
  if (!ledger) {
    console.error('❌ No .ai/ledger.json found. Run `--init` first.');
    process.exit(1);
  }
  const err = validateLedger(ledger);
  if (err) {
    console.error(`❌ Invalid ledger: ${err}`);
    process.exit(1);
  }
  writeLedger(ledger);
  const remaining = ledger.todo.filter(t => !t.done).length;
  const completed = ledger.todo.filter(t => t.done).length;
  console.log(`✅ ledger.json updated — ${completed} done, ${remaining} remaining`);
  if (ledger.current_task) {
    console.log(`⏭️  Next: Phase ${ledger.current_phase} — ${ledger.current_task.title}`);
  }
  process.exit(0);
}

// ═════════════════════════════════════════════════════════════════
// MODE: --validate   (read-only check, writes nothing)
// ═════════════════════════════════════════════════════════════════
if (flags.has('validate')) {
  const ledger = readLedger();
  const err = ledger ? validateLedger(ledger) : 'no .ai/ledger.json found';
  if (err) {
    console.error(`❌ Invalid ledger: ${err}`);
    process.exit(1);
  }
  console.log(`✅ ledger.json valid — ${ledger.todo.filter(t => t.done).length}/${ledger.todo.length} done`);
  process.exit(0);
}

// ═════════════════════════════════════════════════════════════════
// MODE: --append-progress   (user-commanded detailed save)
// ═════════════════════════════════════════════════════════════════
if (flags.has('append-progress')) {
  const ledger = readLedger();
  if (!ledger) {
    console.error('❌ No .ai/ledger.json found. Run `--init` first.');
    process.exit(1);
  }
  const err = validateLedger(ledger);
  if (err) {
    console.error(`❌ Invalid ledger: ${err}`);
    process.exit(1);
  }

  // Resolve files: explicit --files arg wins, else git scan since last_full_progress_save
  let files;
  if (args.files) {
    files = args.files.split(',').map(s => s.trim()).filter(Boolean).map(f => ({ file: f }));
  } else {
    const sinceIso = ledger.last_full_progress_save || ledger.last_saved
                  || new Date(Date.now() - 6 * 3600 * 1000).toISOString();
    files = gitChangedFilesSince(sinceIso);
  }

  appendProgressBlock({ ledger, notes: args.notes, files });
  ledger.last_full_progress_save = now();
  writeLedger(ledger);

  console.log(`✅ Appended progress block to .ai/progress.md`);
  console.log(`📁 ${files.length} file change(s) recorded`);
  console.log(`🔖 Current: Phase ${ledger.current_phase} — ${ledger.current_task?.title || '(no current task)'}`);
  process.exit(0);
}

// ═════════════════════════════════════════════════════════════════
// MODE: no flags   (manual interactive save from terminal)
// ═════════════════════════════════════════════════════════════════
console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('🖥️  LEDGER — MANUAL SAVE (interactive)');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

const ledger = readLedger();
if (!ledger) {
  console.error('❌ No .ai/ledger.json found.');
  console.error('   Run: node .ai/trigger-ledger-update.cjs --init');
  process.exit(1);
}

console.log(`📂 Project       : ${ledger.project}`);
console.log(`🔖 Current phase : ${ledger.current_phase}`);
console.log(`📌 Current task  : ${ledger.current_task?.title || '(none)'}`);
console.log(`✅ Done so far   : ${ledger.todo.filter(t => t.done).length} / ${ledger.todo.length}`);

const sinceIso = ledger.last_full_progress_save || ledger.last_saved
              || new Date(Date.now() - 6 * 3600 * 1000).toISOString();
const files = gitChangedFilesSince(sinceIso);
if (files.length > 0) {
  console.log(`\n📁 Files changed since last full save (${nowHuman()}):`);
  files.forEach(f => console.log(`   - ${f.file} (${f.status})`));
}

const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = q => new Promise(r => rl.question(q, a => r(a.trim())));

(async () => {
  const notes = await ask('\n💬 Brief notes about what was done (one or two sentences):\n   > ');
  rl.close();

  appendProgressBlock({ ledger, notes, files });
  ledger.last_full_progress_save = now();
  writeLedger(ledger);

  console.log(`\n✅ Saved.`);
  console.log(`   ledger.json   → last_full_progress_save updated`);
  console.log(`   progress.md   → block appended (${files.length} file change(s))`);
  process.exit(0);
})();

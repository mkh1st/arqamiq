/**
 * Fails when the Bangla and English message files differ (missing key, extra key, different ICU
 * placeholders, blank text). Usage: npm run i18n:check [dir]   (default: src/i18n/messages)
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { diffMessages, type Messages } from '../src/i18n/keys';

const dir = process.argv[2] ?? 'src/i18n/messages';
const load = (f: string) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as Messages;
const en = load('en.json');
const bn = load('bn.json');

let problems = 0;
const report = (what: string, list: string[]) => {
  for (const k of list) {
    problems++;
    console.error(`  ✘ ${what}: ${k}`);
  }
};
const fromEn = diffMessages(en, bn);
report('missing in bn.json', fromEn.missing);
report('missing in en.json', fromEn.extra);
report('ICU placeholders differ', fromEn.placeholderMismatch);
report('blank in bn.json', fromEn.empty);
report('blank in en.json', diffMessages(bn, en).empty);

if (problems) {
  console.error(`i18n check failed: ${problems} problem(s)`);
  process.exit(1);
}
console.log('✔ i18n: bn.json and en.json match');

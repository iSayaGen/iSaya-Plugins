// Leak test: fails if tracked or new (not ignored) text files contain
// private Windows/Unix user paths, personal emails, or words listed in local.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const self = 'tests/leak.test.mjs';
const binaryExt = new Set(['.png', '.jpg', '.gif', '.woff2', '.mp4', '.ico']);
const winUser = /[A-Za-z]:\\Users\\/i;
const unixHome = /\/(home|Users)\/[^\/\s]+/;
const email = /[\w.+-]+@[\w-]+\.[\w.]+/g;
const allowedEmail = /@(users\.noreply\.github\.com|anthropic\.com|example\.com)$/;

function leakWords() {
  const p = join(root, 'local.json');
  if (!existsSync(p)) return [];
  const data = JSON.parse(readFileSync(p, 'utf8'));
  return Array.isArray(data.leakWords) ? data.leakWords.map((w) => String(w).toLowerCase()) : [];
}

test('no private paths, emails or listed words in repo files', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split(/\r?\n/)
    .filter(Boolean)
    .map((f) => f.replace(/\\/g, '/'));

  const words = leakWords();
  const problems = [];

  for (const file of files) {
    if (file === self) continue;
    if (binaryExt.has(extname(file).toLowerCase())) continue;
    const full = join(root, file);
    if (!existsSync(full)) continue;
    const lines = readFileSync(full, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      const where = `${file}:${i + 1}`;
      if (winUser.test(line)) problems.push(`${where} Windows user path`);
      if (unixHome.test(line)) problems.push(`${where} Unix home path`);
      for (const m of line.match(email) || []) {
        if (!allowedEmail.test(m)) problems.push(`${where} email ${m}`);
      }
      const lower = line.toLowerCase();
      for (const w of words) {
        if (w && lower.includes(w)) problems.push(`${where} listed word`);
      }
    });
  }

  assert.deepEqual(problems, [], `Leaks found:\n${problems.join('\n')}`);
});

#!/usr/bin/env node
// Критерий 1: чистота репо — слова словаря, абсолютные пути пользователя, IP-адреса, запрещённые имена папок.
// Исключения — CHANGELOG.md и tests/clean/allow.json ({ "<путь или маска>": "<причина>" }).
//   node scripts/dev/check-clean.mjs [--root <каталог>] [--json]
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMain, opt } from '../lib/cli.mjs';
import { HARNESS_ROOT } from '../lib/project.mjs';
import { matchGlob } from '../lib/glob.mjs';
import { repoFiles } from '../lib/repo-files.mjs';

/** Словарь: [метка, регулярка]. Регистр не учитывается, кроме ERP (целым словом). */
export const DICTIONARY = [
  ['aiplus', /aiplus/iu], ['айплюс', /айплюс/iu], ['ai_plus', /ai_plus/iu], ['AIPLUS_', /AIPLUS_/iu],
  ['miniapp', /miniapp/iu], ['vibekit', /vibekit/iu], ['webview', /webview/iu], ['flutter', /flutter/iu],
  ['dart', /dart/iu], ['uikit', /uikit/iu], ['ApButton', /ApButton/iu], ['trello', /trello/iu],
  ['it.aiplus', /it\.aiplus/iu], ['ученик', /ученик/iu], ['родител', /родител/iu], ['казах', /казах/iu],
  ['l10n-ru-kk', /l10n-ru-kk/iu], ['mobile-token', /mobile-token/iu], ['ERP', /(?<![A-Za-z0-9_])ERP(?![A-Za-z0-9_])/u],
];

const USER_PATHS = [
  ['путь пользователя', /[A-Za-z]:\\+Users\\+[A-Za-z0-9._-]+/],
  ['путь пользователя', /(?<![\w.])\/home\/[A-Za-z0-9._-]+\//],
  ['путь пользователя', /(?<![\w.])\/Users\/[A-Za-z0-9._-]+\//],
];

const IP = /(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\w.]*\d)/g;
const IP_OK = [/^127\./, /^0\.0\.0\.0$/, /^192\.0\.2\./, /^198\.51\.100\./, /^203\.0\.113\./, /^255\.255\.255\.\d+$/];

export const BANNED_DIRS = ['contracts', 'standards', 'integration', 'access'];

/** Находки в тексте файла: [{ file, line, word }]. */
export function findIssues(text, file = '') {
  const out = [];
  String(text).split(/\r?\n/).forEach((line, i) => {
    for (const [word, re] of [...DICTIONARY, ...USER_PATHS]) if (re.test(line)) out.push({ file, line: i + 1, word });
    for (const m of line.matchAll(IP)) {
      const ip = m.slice(1, 5).map(Number);
      if (ip.some((n) => n > 255) || IP_OK.some((r) => r.test(m[0]))) continue;
      out.push({ file, line: i + 1, word: `IP ${m[0]}` });
    }
  });
  return out;
}

export function loadAllow(root) {
  const f = join(root, 'tests', 'clean', 'allow.json');
  if (!existsSync(f)) return {};
  const raw = JSON.parse(readFileSync(f, 'utf8'));
  return Object.fromEntries(Object.entries(raw).filter(([, why]) => typeof why === 'string' && why.trim()));
}

export function checkClean(root) {
  const allow = Object.keys(loadAllow(root));
  const findings = [];
  for (const file of repoFiles(root)) {
    const segs = file.split('/');
    const banned = segs.slice(0, -1).find((s) => BANNED_DIRS.includes(s));
    if (banned) findings.push({ file, line: 0, word: `папка ${banned}` });
    if (file === 'CHANGELOG.md' || allow.some((a) => matchGlob(file, a))) continue;
    const buf = readFileSync(join(root, ...segs));
    if (buf.includes(0)) continue;
    findings.push(...findIssues(buf.toString('utf8'), file));
  }
  return findings;
}

if (isMain(import.meta.url)) {
  const root = resolve(opt(process.argv, '--root') ?? HARNESS_ROOT);
  const findings = checkClean(root);
  if (process.argv.includes('--json')) process.stdout.write(`${JSON.stringify({ ok: !findings.length, findings }, null, 2)}\n`);
  else {
    for (const f of findings) console.log(`  x ${f.file}:${f.line} — ${f.word}`);
    console.log(findings.length ? `\nКРАСНЫЙ — находок: ${findings.length}` : 'ЗЕЛЁНЫЙ — словарь, пути и адреса чисты');
  }
  process.exit(findings.length ? 1 : 0);
}

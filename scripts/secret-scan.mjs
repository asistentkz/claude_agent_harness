#!/usr/bin/env node
// Запасной поиск секретов, когда gitleaks не установлен (правило no-secrets-in-code).
//   node secret-scan.mjs [--json]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './lib/cli.mjs';
import { findProjectRoot } from './lib/project.mjs';
import { Report, finish } from './lib/report.mjs';
import { walk, rel } from './lib/fsx.mjs';
import { matchAny } from './lib/glob.mjs';

// strong — узнаваемый формат ключа: ловится всегда, «example» рядом его не оправдывает.
export const PATTERNS = [
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, what: 'приватный ключ', strong: true },
  { re: /\bAKIA[0-9A-Z]{16}\b/, what: 'ключ доступа облака', strong: true },
  { re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/, what: 'токен GitHub', strong: true },
  { re: /\bgithub_pat_[A-Za-z0-9_]{22,}/, what: 'токен GitHub', strong: true },
  { re: /\bsk-[A-Za-z0-9_-]{20,}\b/, what: 'ключ внешнего API', strong: true },
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/, what: 'токен мессенджера', strong: true },
  { re: /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, what: 'готовый токен JWT', strong: true },
  { re: /\bBearer\s+[A-Za-z0-9._-]{20,}/, what: 'токен в заголовке прямо в коде' },
  { re: /(password|passwd|secret|api[_-]?key|apikey|token|access[_-]?key)\s*[:=]\s*['"`]([^'"`\s${}]{8,})['"`]/i, what: 'пароль или ключ значением', weak: true, label: true },
  { re: /(postgres|postgresql|mysql|mongodb(\+srv)?):\/\/[^\s'"/:@]+:[^\s'"@]+@/, what: 'строка подключения с паролем', weak: true },
];

// Исключения сверяются с найденным значением, а не со строкой: «example» в комментарии рядом не прячет пароль.
const ALLOW = [
  /example|sample|placeholder|dummy|fake|changeme|your[_-]?(key|token)|<[^>]+>|xxx+|\*{3,}|\.\.\./i,
  /process\.env|os\.Getenv|os\.LookupEnv|getenv\(|import\.meta\.env/,
];

// Значение — имя метки поля со словом ключа (password: 'login_password'), а не сам пароль.
const isFieldLabel = (key, value) => /^[a-z]+(_[a-z]+)+$/.test(value) && value.replace(/_/g, '').includes(key.toLowerCase().replace(/[_-]/g, ''));

// В тестах слабые образцы (пароль значением, строка подключения) — обычные фикстуры; сильные (ключи, токены) ловятся везде.
const TEST_FILE = /(_test\.go|\.test\.[cm]?[jt]sx?|\.spec\.[cm]?[jt]sx?|(^|\/)test_[^/]+\.py$|_test\.py$|Test\.php$|(^|\/)tests?\/|(^|\/)testdata\/)/;
const LOOPBACK_DSN = /:\/\/[^\s'"/:@]+:[^\s'"@]+@(localhost|127\.0\.0\.1|\[::1\])[:/]/;

const EXTS = ['.go', '.mjs', '.js', '.ts', '.tsx', '.json', '.yaml', '.yml', '.toml', '.md', '.sh', '.ps1', '.py', '.php', '.html', '.css', '.sql', '.env.example', '.txt'];
const SECRET_FILES = ['.env', 'credentials.json', 'credentials.yaml', 'service-account.json'];

function gitignored(root, name) {
  const gi = join(root, '.gitignore');
  if (!existsSync(gi)) return false;
  return readFileSync(gi, 'utf8').split(/\r?\n/).map((l) => l.trim().replace(/^\//, '')).some((l) => l === name || l === `${name}*` || (name.startsWith('.env') && l === '.env*'));
}

/** skip — glob-и от корня проекта (secretScanSkip адаптеров с префиксом root): зависимости и кеши не сканируются. */
export function scanSecrets(root, report, { skip = [] } = {}) {
  for (const f of walk(root, EXTS)) {
    const where = rel(root, f);
    if (/(^|\/)\.env$/.test(where)) continue;
    if (skip.length && matchAny(where, skip)) continue;
    const isTest = TEST_FILE.test(where);
    readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
      if (line.length > 2000) return;
      for (const p of PATTERNS) {
        if (p.weak && (isTest || LOOPBACK_DSN.test(line))) continue;
        const exempt = (m) => ALLOW.some((a) => a.test(m[0])) || (p.label && isFieldLabel(m[1], m[2]));
        // все совпадения в строке: исключённое первое не прячет секрет дальше по строке
        if ([...line.matchAll(new RegExp(p.re.source, `${p.re.flags}g`))].some((m) => p.strong || !exempt(m))) {
          report.error(`похоже на ${p.what}`, { where: `${where}:${i + 1}`, rule: 'no-secrets-in-code', hint: 'значение — в .env (init-env) или секреты CI, в коде только имя переменной' });
          break;
        }
      }
    });
  }
  for (const name of SECRET_FILES) {
    if (existsSync(join(root, name)) && !gitignored(root, name)) {
      report.error(`файл ${name} есть в проекте и не закрыт .gitignore`, { rule: 'no-secrets-in-code', hint: `добавь ${name} в .gitignore до коммита` });
    }
  }
  if (!existsSync(join(root, '.gitignore'))) {
    report.error('в проекте нет .gitignore', { rule: 'no-secrets-in-code', hint: 'запусти sync-to-project: он допишет нужные строки' });
  }
  return report;
}

if (isMain(import.meta.url)) {
  const root = findProjectRoot() ?? process.cwd();
  const report = scanSecrets(root, new Report('Секреты (запасной поиск)'));
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ ok: report.ok, errors: report.errors })}\n`);
    process.exit(report.ok ? 0 : 1);
  }
  report.note('это запасной поиск; для полной проверки поставь gitleaks');
  report.print();
  finish(report.ok, 'секретов не найдено');
}

#!/usr/bin/env node
// PHP для каркаса Laravel: php.ini с нужными расширениями (Windows), проверка расширений, закреплённый composer.phar.
//   node php-setup.mjs              — Windows: php.ini рядом с php.exe из php.ini-development; существующий не
//                                     затирается (разовая копия php.ini.ah-backup), в нём только включаются расширения
//   node php-setup.mjs --check      — расширения и PASSWORD_ARGON2ID; недостающее — в вывод, код 1 (probe doctor)
//   node php-setup.mjs --composer   — .tools/composer.phar в текущем каталоге (backend/) из кеша пользователя или
//                                     getcomposer.org со сверкой sha256 (шаг deps)
// XAMPP не используется: его PHP старый и со своим php.ini.
import { spawnSync } from 'node:child_process';
import * as nodeFs from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheHome, download, sha256File } from '../lib/download.mjs';
import { isMain } from '../lib/cli.mjs';
import { findKnown, osKey } from '../lib/tools.mjs';

/** Расширения, которые включаются в php.ini на Windows (ext/php_<имя>.dll). */
export const ENABLE = ['curl', 'fileinfo', 'intl', 'mbstring', 'openssl', 'pdo_pgsql', 'pgsql', 'sodium', 'zip'];

/** Что проверяет --check: включаемые и встроенные (на Linux они в php-xml и php-common). */
export const REQUIRED = [...ENABLE, 'ctype', 'dom', 'session', 'tokenizer', 'xml', 'xmlwriter'];

/** Закреплённый Composer: sha256 — из официального composer.phar.sha256sum. */
export const COMPOSER = {
  version: '2.11.4',
  url: 'https://getcomposer.org/download/2.11.4/composer.phar',
  sha256: '564e8ef1c09f08d3e3244b652e61379ee5153a8ea014debce0490ac9f81ec8de',
};

const EXT_LINE = (name) => new RegExp(`^\\s*extension\\s*=\\s*["']?(php_)?${name}(\\.dll|\\.so)?["']?\\s*(;.*)?$`, 'i');
const EXT_COMMENTED = (name) => new RegExp(`^\\s*;\\s*extension\\s*=\\s*["']?(php_)?${name}(\\.dll|\\.so)?["']?\\s*$`, 'i');
const ANY_EXT = /^\s*;?\s*extension\s*=/i;
const DIR_ACTIVE = /^\s*extension_dir\s*=/i;
const DIR_WINDOWS = /^\s*;\s*extension_dir\s*=\s*["']?ext["']?\s*$/i;

/**
 * Текст php.ini с включёнными расширениями и extension_dir = "ext" (если своего нет).
 * Закомментированная строка раскомментируется, недостающая — добавляется после последней строки extension=.
 * → { text, changed: ['extension_dir', 'intl', …] }; повторный вызов ничего не меняет.
 */
export function patchIni(text, exts = ENABLE) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = String(text).split(/\r?\n/);
  const changed = [];
  if (!lines.some((l) => DIR_ACTIVE.test(l))) {
    const at = lines.findIndex((l) => DIR_WINDOWS.test(l));
    if (at >= 0) lines[at] = 'extension_dir = "ext"';
    else lines.push('extension_dir = "ext"');
    changed.push('extension_dir');
  }
  for (const name of exts) {
    if (lines.some((l) => EXT_LINE(name).test(l))) continue;
    const at = lines.findIndex((l) => EXT_COMMENTED(name).test(l));
    if (at >= 0) lines[at] = `extension=${name}`;
    else {
      let last = -1;
      lines.forEach((l, i) => { if (ANY_EXT.test(l)) last = i; });
      if (last < 0) lines.push(`extension=${name}`);
      else lines.splice(last + 1, 0, `extension=${name}`);
    }
    changed.push(name);
  }
  return { text: lines.join(eol), changed };
}

/** Код PHP, печатающий JSON недостающего: расширения и PASSWORD_ARGON2ID. */
export function checkScript(required = REQUIRED) {
  return `$m=[];foreach(${JSON.stringify(required).replace(/"/g, "'")} as $e){if(!extension_loaded($e))$m[]=$e;}`
    + "if(!defined('PASSWORD_ARGON2ID'))$m[]='PASSWORD_ARGON2ID';echo json_encode($m);";
}

/** Недостающее из вывода checkScript; null — вывод не разобрался. */
export function parseMissing(out) {
  const m = /\[[^\]]*\]\s*$/.exec(String(out ?? '').trim());
  if (!m) return null;
  try {
    const list = JSON.parse(m[0]);
    return Array.isArray(list) ? list.map(String) : null;
  } catch {
    return null;
  }
}

// подсказки — от расположения этого скрипта: на шаге 0.2 .harness/ в проекте ещё нет
const DOCTOR = fileURLToPath(new URL('../doctor.mjs', import.meta.url));

const isXampp = (p) => /xampp/i.test(String(p ?? ''));

/** php из известных папок (как у doctor), затем из PATH; XAMPP пропускается. → путь или 'php' или null. */
export function findPhp({ env = process.env, spawn = spawnSync } = {}) {
  const known = findKnown({ id: 'php' }, { os: osKey(), env });
  if (known) return known;
  const r = spawn('php', ['-r', 'echo PHP_BINARY;'], { encoding: 'utf8', env, windowsHide: true });
  if (r.error || r.status !== 0) return null;
  const bin = String(r.stdout ?? '').trim();
  return bin && !isXampp(bin) ? bin : null;
}

/** Недостающее у php: [] — всё есть; null — php не запустился. */
export function missingOf(php, { env = process.env, spawn = spawnSync } = {}) {
  const r = spawn(php, ['-r', checkScript()], { encoding: 'utf8', env, windowsHide: true });
  if (r.error || r.status !== 0) return null;
  return parseMissing(r.stdout);
}

function hints() {
  const os = osKey();
  if (os === 'windows') return `node "${fileURLToPath(import.meta.url)}" — включит расширения в php.ini`;
  if (os === 'mac') return 'brew install php@8.5 && brew link --overwrite --force php@8.5';
  return 'sudo apt-get install -y php-cli php-pgsql php-mbstring php-xml php-intl php-curl php-zip';
}

function check() {
  const php = findPhp();
  if (!php) {
    console.log(`php не найден — сначала установи PHP 8.4+ (node "${DOCTOR}" --install)`);
    return 1;
  }
  const miss = missingOf(php);
  if (miss === null) {
    console.log(`php не запустился (${php}) — проверь установку PHP`);
    return 1;
  }
  if (miss.length) {
    console.log(`в PHP не хватает: ${miss.join(', ')} — ${hints()}`);
    return 1;
  }
  console.log(`[ok] расширения PHP на месте (${php})`);
  return 0;
}

/**
 * php.ini в каталоге dir: нет — создаётся из php.ini-development; есть и чего-то не хватает — разовая копия
 * php.ini.ah-backup (существующая не затирается) и включение недостающего; всё на месте — файлы не трогаются.
 * fs — модуль с existsSync/copyFileSync/readFileSync/writeFileSync (тесты подставляют свой).
 * → { code, lines }: code 0 — php.ini готов; 1 — нечего взять за основу или нет прав на запись.
 */
export function applyIni(dir, { fs = nodeFs, enable = ENABLE } = {}) {
  const ini = join(dir, 'php.ini');
  const lines = [];
  try {
    let source;
    const exists = fs.existsSync(ini);
    if (exists) {
      source = fs.readFileSync(ini, 'utf8');
    } else {
      const dev = join(dir, 'php.ini-development');
      if (!fs.existsSync(dev)) {
        lines.push(`нет ни php.ini, ни php.ini-development в ${dir} — переустанови PHP: winget install --id PHP.PHP.8.5 -e`);
        return { code: 1, lines };
      }
      source = fs.readFileSync(dev, 'utf8');
      lines.push(`php.ini создаётся из php.ini-development: ${ini}`);
    }
    const { text, changed } = patchIni(source, enable);
    // свой php.ini человека — разовая копия перед первой правкой; готовый файл не трогается вовсе
    const backup = join(dir, 'php.ini.ah-backup');
    if (exists && changed.length && !fs.existsSync(backup)) {
      fs.copyFileSync(ini, backup);
      lines.push(`php.ini уже есть — разовая копия: ${backup}`);
    }
    if (changed.length || !exists) fs.writeFileSync(ini, text);
    lines.push(changed.length ? `включено: ${changed.join(', ')}` : 'нужные расширения уже включены');
    return { code: 0, lines };
  } catch (e) {
    if (e?.code === 'EPERM' || e?.code === 'EACCES') {
      lines.push(`нет прав на запись в ${dir} — запусти от администратора: открой PowerShell «Запуск от имени администратора» и повтори команду`);
      return { code: 1, lines };
    }
    throw e;
  }
}

function setupWindows() {
  if (process.platform !== 'win32') {
    console.log(`Включение расширений в php.ini — для Windows. Здесь расширения ставит пакетный менеджер: ${hints()}`);
    return check();
  }
  const php = findPhp();
  if (!php || php === 'php') {
    console.log('PHP не найден в известных папках и в PATH. Установи: winget install --id PHP.PHP.8.5 -e');
    return 1;
  }
  const { code, lines } = applyIni(dirname(php));
  for (const l of lines) console.log(l);
  return code === 0 ? check() : code;
}

async function composer() {
  // composer.phar без PHP бесполезен: код 127 — ядро покажет «нет инструмента», как у прочих шагов
  if (!findPhp()) {
    console.error(`php не установлен — нет инструмента: composer.phar запускается только через PHP (node "${DOCTOR}" --install)`);
    return 127;
  }
  const dest = join(process.cwd(), '.tools', 'composer.phar');
  if (nodeFs.existsSync(dest) && sha256File(dest) === COMPOSER.sha256) return 0;
  try {
    const r = await download(COMPOSER.url, { sha256: COMPOSER.sha256, dest, cacheDir: join(cacheHome(), 'composer') });
    console.log(`composer ${COMPOSER.version}: .tools/composer.phar${r.cached ? ' (из кеша)' : ''}`);
    return 0;
  } catch (e) {
    console.error(String(e.message ?? e));
    return 1;
  }
}

if (isMain(import.meta.url)) {
  const arg = process.argv[2];
  let code;
  if (arg === '--check') code = check();
  else if (arg === '--composer') code = await composer();
  else if (!arg) code = setupWindows();
  else {
    console.error('использование: node php-setup.mjs [--check | --composer]');
    code = 2;
  }
  process.exitCode = code;
}

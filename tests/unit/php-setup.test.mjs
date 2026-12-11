// setup/php-setup.mjs: включение расширений в php.ini (чистые функции на отрывке php.ini-development PHP 8.5),
// разбор проверки расширений, запись php.ini (applyIni на временном каталоге), отказ --composer без PHP. Без сети и без PHP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { envWithPath, importRepo, run, tmpDir } from '../helpers.mjs';

// в дистрибутиве PHP для Windows файл с CRLF; в git он хранится с LF (.gitattributes) — переводы строк ставим здесь
const DEV_INI = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'php-setup', 'php.ini-development'), 'utf8')
  .replace(/\r?\n/g, '\r\n');
const { COMPOSER, ENABLE, REQUIRED, applyIni, checkScript, findPhp, parseMissing, patchIni } = await importRepo('scripts/setup/php-setup.mjs');

/**
 * PATH без PHP: пустой временный каталог. Каталог node не годится — winget и установщики кладут php
 * рядом с node; скрипту php-setup сам node в PATH не нужен (его запускают по process.execPath).
 */
const noPhpEnv = (t) => envWithPath(tmpDir(t, 'ah-nophp-'), { AH_TOOLS_PATH_ONLY: '1' });
const { parseSha256Sum } = await importRepo('scripts/lib/download.mjs');

const active = (text) => text.split(/\r?\n/).filter((l) => /^\s*extension\s*=/.test(l)).map((l) => l.split('=')[1].trim());

test('php.ini-development: включаются все девять расширений и extension_dir = "ext"', () => {
  const { text, changed } = patchIni(DEV_INI);
  assert.deepEqual(changed, ['extension_dir', ...ENABLE]);
  assert.deepEqual(active(text).sort(), [...ENABLE].sort());
  assert.match(text, /^extension_dir = "ext"\r$/m, 'раскомментирована строка «On windows»');
  assert.match(text, /^;extension_dir = "\.\/"\r$/m, 'строка для Unix не тронута');
  assert.match(text, /^;extension=gd\r$/m, 'чужие расширения остаются закомментированными');
});

test('переводы строк CRLF и прочий текст сохраняются; повторный вызов ничего не меняет', () => {
  const once = patchIni(DEV_INI).text;
  assert.equal(once.split('\r\n').length, DEV_INI.split('\r\n').length);
  assert.ok(!/[^\r]\n/.test(once), 'одиночных \\n нет');
  assert.match(once, /\[Date\]\r\n;date\.timezone =/);
  const twice = patchIni(once);
  assert.deepEqual(twice.changed, []);
  assert.equal(twice.text, once);
});

test('свой php.ini: старое имя php_x.dll и свой extension_dir засчитываются, недостающее — после последней строки extension', () => {
  const ini = ['[PHP]', 'extension_dir = "C:\\php\\ext"', 'extension=php_curl.dll', 'extension="mbstring"', ';extension=intl', 'memory_limit = 256M', ''].join('\n');
  const { text, changed } = patchIni(ini);
  assert.ok(!changed.includes('extension_dir'));
  assert.ok(!changed.includes('curl') && !changed.includes('mbstring'));
  assert.ok(changed.includes('intl') && changed.includes('pdo_pgsql'));
  const lines = text.split('\n');
  assert.equal(lines[1], 'extension_dir = "C:\\php\\ext"');
  assert.equal(lines[4], 'extension=intl');
  assert.ok(lines.indexOf('extension=pdo_pgsql') > lines.indexOf('extension=intl'));
  assert.ok(lines.indexOf('extension=pdo_pgsql') < lines.indexOf('memory_limit = 256M'));
});

test('пустой php.ini: всё дописывается в конец', () => {
  const { text, changed } = patchIni('');
  assert.equal(changed.length, ENABLE.length + 1);
  assert.deepEqual(active(text).sort(), [...ENABLE].sort());
});

test('проверка расширений: код PHP называет всё из REQUIRED и argon2id; вывод разбирается', () => {
  const code = checkScript();
  for (const e of REQUIRED) assert.ok(code.includes(`'${e}'`), e);
  assert.match(code, /PASSWORD_ARGON2ID/);
  assert.doesNotMatch(code, /"/, 'без двойных кавычек: строка идёт аргументом php -r');
  assert.deepEqual(parseMissing('[]'), []);
  assert.deepEqual(parseMissing('Warning: что-то\n["intl","PASSWORD_ARGON2ID"]'), ['intl', 'PASSWORD_ARGON2ID']);
  assert.equal(parseMissing('Fatal error'), null);
});

test('findPhp только по PATH (AH_TOOLS_PATH_ONLY): XAMPP не принимается, другой php — да, не запустился — null', () => {
  const env = { AH_TOOLS_PATH_ONLY: '1' };
  const xampp = () => ({ status: 0, stdout: 'C:\\xampp\\php\\php.exe' });
  assert.equal(findPhp({ env, spawn: xampp }), null);
  const other = () => ({ status: 0, stdout: '/usr/bin/php' });
  assert.equal(findPhp({ env, spawn: other }), '/usr/bin/php');
  assert.equal(findPhp({ env, spawn: () => ({ error: new Error('ENOENT') }) }), null);
});

test('composer закреплён: версия 2.11.4, sha256 в формате официального .sha256sum', () => {
  assert.equal(COMPOSER.version, '2.11.4');
  assert.equal(COMPOSER.url, `https://getcomposer.org/download/${COMPOSER.version}/composer.phar`);
  assert.equal(parseSha256Sum(`${COMPOSER.sha256}  composer.phar\n`, 'composer.phar'), COMPOSER.sha256);
});

test('--composer без PHP — код 127 («нет инструмента»), файл не качается', (t) => {
  const dir = tmpDir(t, 'ah-php-');
  const r = run('scripts/setup/php-setup.mjs', ['--composer'], { cwd: dir, env: noPhpEnv(t) });
  assert.equal(r.code, 127, r.out);
  assert.match(r.out, /php не установлен/);
  assert.ok(!fs.existsSync(path.join(dir, '.tools')));
});

test('--check без PHP — код 1 и первая строка с причиной; неизвестный ключ — код 2', (t) => {
  const dir = tmpDir(t, 'ah-php-');
  const env = noPhpEnv(t);
  const r = run('scripts/setup/php-setup.mjs', ['--check'], { cwd: dir, env });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out.trim().split('\n')[0], /php не найден/);
  assert.equal(run('scripts/setup/php-setup.mjs', ['--what'], { cwd: dir, env }).code, 2);
});

test('applyIni: нет php.ini — создаётся из php.ini-development; повтор — без записи', (t) => {
  const dir = tmpDir(t, 'ah-phpini-');
  fs.writeFileSync(path.join(dir, 'php.ini-development'), DEV_INI);
  const first = applyIni(dir);
  assert.equal(first.code, 0, first.lines.join('\n'));
  const ini = path.join(dir, 'php.ini');
  assert.deepEqual(active(fs.readFileSync(ini, 'utf8')).sort(), [...ENABLE].sort());
  assert.ok(!fs.existsSync(path.join(dir, 'php.ini.ah-backup')), 'копия нужна только своему php.ini');
  const writes = [];
  const spy = { ...fs, writeFileSync: (...a) => { writes.push(a[0]); return fs.writeFileSync(...a); }, copyFileSync: (...a) => { writes.push(a[1]); return fs.copyFileSync(...a); } };
  const again = applyIni(dir, { fs: spy });
  assert.equal(again.code, 0);
  assert.deepEqual(writes, [], 'повторный вызов ничего не пишет');
  assert.match(again.lines.join('\n'), /уже включены/);
});

test('applyIni: свой php.ini — разовая копия .ah-backup, вторая копия не затирает первую', (t) => {
  const dir = tmpDir(t, 'ah-phpini-');
  const ini = path.join(dir, 'php.ini');
  const backup = path.join(dir, 'php.ini.ah-backup');
  fs.writeFileSync(ini, '[PHP]\nmemory_limit = 256M\n');
  assert.equal(applyIni(dir).code, 0);
  assert.equal(fs.readFileSync(backup, 'utf8'), '[PHP]\nmemory_limit = 256M\n');
  assert.match(fs.readFileSync(ini, 'utf8'), /^extension=intl$/m);
  fs.writeFileSync(ini, '[PHP]\nmemory_limit = 512M\n');
  assert.equal(applyIni(dir).code, 0);
  assert.equal(fs.readFileSync(backup, 'utf8'), '[PHP]\nmemory_limit = 256M\n', 'копия — от исходного файла, не перезаписана');
  const ready = tmpDir(t, 'ah-phpini-');
  fs.writeFileSync(path.join(ready, 'php.ini'), patchIni('').text);
  assert.equal(applyIni(ready).code, 0);
  assert.ok(!fs.existsSync(path.join(ready, 'php.ini.ah-backup')), 'готовый php.ini не копируется и не правится');
});

test('applyIni: нет основы — код 1; нет прав на запись — код 1 и «запусти от администратора», без трассы', (t) => {
  const empty = tmpDir(t, 'ah-phpini-');
  const none = applyIni(empty);
  assert.equal(none.code, 1);
  assert.match(none.lines.join('\n'), /php\.ini-development/);
  for (const code of ['EPERM', 'EACCES']) {
    const dir = tmpDir(t, 'ah-phpini-');
    fs.writeFileSync(path.join(dir, 'php.ini-development'), DEV_INI);
    const denied = { ...fs, writeFileSync: () => { throw Object.assign(new Error(`${code}: operation not permitted`), { code }); } };
    const r = applyIni(dir, { fs: denied });
    assert.equal(r.code, 1, code);
    assert.match(r.lines.join('\n'), /от администратора/);
    assert.doesNotMatch(r.lines.join('\n'), /at |Error:/, 'без трассы');
  }
  const other = { ...fs, existsSync: () => { throw Object.assign(new Error('boom'), { code: 'EIO' }); } };
  assert.throws(() => applyIni(empty, { fs: other }), /boom/, 'прочие ошибки не глотаются');
});

test('подсказки php-setup строятся от расположения скрипта, а не от .harness/', () => {
  const text = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'setup', 'php-setup.mjs'), 'utf8');
  assert.doesNotMatch(text, /node \.harness\//);
});

test('--check без PHP: подсказка ведёт на doctor.mjs рядом со скриптом', (t) => {
  const dir = tmpDir(t, 'ah-php-');
  const r = run('scripts/setup/php-setup.mjs', ['--check'], { cwd: dir, env: noPhpEnv(t) });
  assert.ok(r.out.includes(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'doctor.mjs')), r.out);
});

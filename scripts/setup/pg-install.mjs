#!/usr/bin/env node
// Windows: установка PostgreSQL 16 через winget с паролем суперпользователя, который никто не видит.
// Пароль создаётся здесь, уходит установщику через переменную среды процесса и кладётся в
// %APPDATA%\postgresql\pgpass.conf (права только текущему пользователю). В вывод и в чат он не попадает.
// Запись в pgpass уже есть — пароль не меняется: сервер стоит — установка пропускается, нет — ставится с ним же.
//   node .harness/scripts/setup/pg-install.mjs
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

if (process.platform !== 'win32') {
  console.log('Этот установщик — для Windows. macOS: brew install postgresql@16; Linux: sudo apt-get install -y postgresql postgresql-client');
  process.exit(1);
}

const appdata = process.env.APPDATA;
if (!appdata) {
  console.error('Не найден APPDATA — не знаю, куда положить pgpass.conf.');
  process.exit(1);
}
const dir = join(appdata, 'postgresql');
const pgpass = join(dir, 'pgpass.conf');
const SUPERUSER_LINE = /^(localhost|127\.0\.0\.1|\*):(5432|\*):\*:postgres:/;

/** Пароль из строки pgpass host:port:db:user:password (\: и \\ — экранирование). */
function pgpassPassword(line) {
  const fields = [];
  let cur = '';
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '\\' && i + 1 < line.length) cur += line[(i += 1)];
    else if (line[i] === ':' && fields.length < 4) {
      fields.push(cur);
      cur = '';
    } else cur += line[i];
  }
  return cur;
}

const entry = existsSync(pgpass) ? readFileSync(pgpass, 'utf8').split(/\r?\n/).find((l) => SUPERUSER_LINE.test(l)) : undefined;
const installed = existsSync(join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PostgreSQL', '16', 'bin', 'psql.exe'));

if (entry && installed) {
  console.log('PostgreSQL 16 уже стоит, в pgpass.conf есть запись суперпользователя — ничего не меняю.');
  console.log('Дальше: node .harness/scripts/init-env.mjs создаст базу проекта.');
  process.exit(0);
}

const password = entry ? pgpassPassword(entry) : randomBytes(24).toString('hex');
if (entry && !/^[\w.~-]+$/.test(password)) {
  // пароль идёт через командную строку установщика: спецсимволы cmd в нём ломают и разбор, и безопасность
  console.log('[!!] В pgpass.conf есть пароль суперпользователя со спецсимволами — передать его установщику нельзя.');
  console.log('     Поставь PostgreSQL 16 вручную с этим паролем или убери строку postgres из pgpass.conf и повтори.');
  process.exit(1);
}
if (entry) console.log('В pgpass.conf уже есть запись суперпользователя — ставлю с этим же паролем, новый не создаю.');

const diag = join(process.env.LOCALAPPDATA ?? join(appdata, '..', 'Local'), 'Packages', 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe', 'LocalState', 'DiagOutputDir');
console.log('Ставлю PostgreSQL 16. Сейчас может появиться окно с вопросом о правах — нажми «Да».');
console.log(`Внимание: winget может записать параметры установки, включая пароль суперпользователя, в свои журналы: ${diag}`);
console.log('После установки удали оттуда файлы WinGet-*.log и не прикладывай их к сообщениям.');
const r = spawnSync('winget', [
  'install', '--id', 'PostgreSQL.PostgreSQL.16', '-e', '--source', 'winget', '--accept-source-agreements', '--accept-package-agreements',
  '--override', '--mode unattended --superpassword %AH_PG_SUPERPASSWORD% --servicename postgresql-16',
], { stdio: 'inherit', shell: true, env: { ...process.env, AH_PG_SUPERPASSWORD: password } });

if (r.status !== 0) {
  console.log('[!!] Установка не прошла. Запусти PowerShell от имени администратора и повтори:');
  console.log('     node .harness/scripts/setup/pg-install.mjs');
  process.exit(1);
}

if (!entry) {
  mkdirSync(dir, { recursive: true });
  appendFileSync(pgpass, `localhost:5432:*:postgres:${password}\n`);
  const user = process.env.USERNAME;
  if (user) spawnSync('icacls', [pgpass, '/inheritance:r', '/grant:r', `${user}:F`], { stdio: 'ignore' });
  console.log(`Пароль суперпользователя сохранён в ${pgpass} (только для тебя). Показывать его не нужно.`);
}
console.log('Готово. Дальше: node .harness/scripts/init-env.mjs создаст базу проекта.');

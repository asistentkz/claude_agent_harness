// setup/pg-install.mjs (Windows): запись в pgpass уже есть — пароль не меняется; предупреждение о журналах winget
// без самого пароля (L2). winget подменён заглушкой в PATH, APPDATA и ProgramFiles — временные каталоги.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { envWithout, run, tmpDir, writeFiles } from '../helpers.mjs';

// на машине с настоящим PostgreSQL 16 скрипт уходит в ветку «уже стоит» — эти случаи там не проверить
const skip = process.platform !== 'win32'
  || fs.existsSync(path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PostgreSQL', '16', 'bin', 'psql.exe'));

// ProgramFiles Windows переписывает при запуске процесса, поэтому ветка «сервер уже стоит» здесь не проверяется.
function setup(t, { pgpass }) {
  const dir = tmpDir(t, 'ah-pg-');
  const files = {
    'bin/winget.cmd': `@echo %*>> "${path.join(dir, 'winget.log')}"\r\n@exit /b 0\r\n`,
  };
  if (pgpass) files['appdata/postgresql/pgpass.conf'] = pgpass;
  writeFiles(dir, files);
  fs.mkdirSync(path.join(dir, 'appdata'), { recursive: true });
  const env = {
    ...envWithout(['PATH', 'APPDATA', 'LOCALAPPDATA']),
    PATH: `${path.join(dir, 'bin')};${process.env.PATH ?? process.env.Path}`,
    APPDATA: path.join(dir, 'appdata'),
    LOCALAPPDATA: path.join(dir, 'local'),
  };
  return { dir, env, pgpassFile: path.join(dir, 'appdata', 'postgresql', 'pgpass.conf') };
}

const log = (dir) => (fs.existsSync(path.join(dir, 'winget.log')) ? fs.readFileSync(path.join(dir, 'winget.log'), 'utf8') : '');

test('запись в pgpass есть, сервера нет — ставится с тем же паролем, новая строка не пишется', { skip }, (t) => {
  const line = 'localhost:5432:*:postgres:oldpass123\n';
  const { dir, env, pgpassFile } = setup(t, { pgpass: line });
  const r = run('scripts/setup/pg-install.mjs', [], { cwd: dir, env });
  assert.equal(r.code, 0, r.out);
  assert.match(log(dir), /--superpassword oldpass123 /);
  assert.equal(fs.readFileSync(pgpassFile, 'utf8'), line);
  assert.doesNotMatch(r.out, /oldpass123/);
});

test('первая установка: пароль в pgpass, в выводе предупреждение о DiagOutputDir и нет пароля', { skip }, (t) => {
  const { dir, env, pgpassFile } = setup(t, {});
  const r = run('scripts/setup/pg-install.mjs', [], { cwd: dir, env });
  assert.equal(r.code, 0, r.out);
  const password = fs.readFileSync(pgpassFile, 'utf8').trim().split(':').pop();
  assert.match(password, /^[0-9a-f]{48}$/);
  assert.match(r.out, /DiagOutputDir/);
  assert.ok(!r.out.includes(password), 'пароль не печатается');
});

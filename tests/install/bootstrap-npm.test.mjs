// Загрузчики install.sh / install.ps1: зависимости ставит npm ci по lock-файлу, свежий lock — повод
// переставить, ошибка npm останавливает установку (L6). Загрузчик копируется во временный каталог
// с подставным npm и заглушкой install.mjs: настоящий ~/.claude не трогается.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, hasTool, tmpDir, writeFiles } from '../helpers.mjs';

const WIN = process.platform === 'win32';

/** Каталог-копия загрузчика: scripts/package-lock.json, заглушка install.mjs, подставной npm с кодом npmCode. */
function bootstrap(t, { npmCode, modules }) {
  const dir = tmpDir(t, 'ah-boot-');
  fs.copyFileSync(path.join(ROOT, 'install.sh'), path.join(dir, 'install.sh'));
  fs.copyFileSync(path.join(ROOT, 'install.ps1'), path.join(dir, 'install.ps1'));
  writeFiles(dir, {
    'scripts/package-lock.json': '{}\n',
    'scripts/install.mjs': "console.log('STUB-INSTALL');\n",
    'bin/npm': `#!/bin/sh\necho "NPM $*" >> "${path.join(dir, 'npm.log').split(path.sep).join('/')}"\nexit ${npmCode}\n`,
    'bin/npm.cmd': `@echo NPM %*>> "${path.join(dir, 'npm.log')}"\r\n@exit /b ${npmCode}\r\n`,
  });
  fs.chmodSync(path.join(dir, 'bin', 'npm'), 0o755);
  if (modules) {
    writeFiles(dir, { 'scripts/node_modules/.package-lock.json': '{}\n' });
    const old = new Date(Date.now() - 3_600_000);
    if (modules === 'stale') fs.utimesSync(path.join(dir, 'scripts', 'node_modules', '.package-lock.json'), old, old);
    else fs.utimesSync(path.join(dir, 'scripts', 'package-lock.json'), old, old);
  }
  return dir;
}

const npmLog = (dir) => (fs.existsSync(path.join(dir, 'npm.log')) ? fs.readFileSync(path.join(dir, 'npm.log'), 'utf8') : '');

function runSh(dir) {
  const env = { ...process.env, PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH ?? process.env.Path ?? ''}` };
  delete env.Path;
  return spawnSync('sh', [path.join(dir, 'install.sh').split(path.sep).join('/')], { cwd: dir, env, encoding: 'utf8' });
}

function runPs(dir) {
  const env = { ...process.env, PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH ?? process.env.Path ?? ''}` };
  delete env.Path;
  return spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'install.ps1')], { cwd: dir, env, encoding: 'utf8' });
}

const shSkip = !hasTool('sh', ['-c', 'exit 0']);
const psSkip = !WIN;

test('install.sh: нет node_modules → npm ci; ошибка npm → код 1, установка не идёт', { skip: shSkip }, (t) => {
  const dir = bootstrap(t, { npmCode: 3 });
  const r = runSh(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(npmLog(dir), /NPM ci /);
  assert.doesNotMatch(r.stdout, /STUB-INSTALL/);
});

test('install.sh: lock новее node_modules → npm ci и затем установка', { skip: shSkip }, (t) => {
  const dir = bootstrap(t, { npmCode: 0, modules: 'stale' });
  const r = runSh(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(npmLog(dir), /NPM ci /);
  assert.match(r.stdout, /STUB-INSTALL/);
});

test('install.sh: node_modules свежее lock → npm не запускается', { skip: shSkip }, (t) => {
  const dir = bootstrap(t, { npmCode: 3, modules: 'fresh' });
  const r = runSh(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(npmLog(dir), '');
});

test('install.ps1: нет node_modules → npm ci; ошибка npm → код 1, установка не идёт', { skip: psSkip }, (t) => {
  const dir = bootstrap(t, { npmCode: 3 });
  const r = runPs(dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(npmLog(dir), /NPM ci /);
  assert.doesNotMatch(r.stdout, /STUB-INSTALL/);
});

test('install.ps1: lock новее node_modules → npm ci и затем установка', { skip: psSkip }, (t) => {
  const dir = bootstrap(t, { npmCode: 0, modules: 'stale' });
  const r = runPs(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(npmLog(dir), /NPM ci /);
  assert.match(r.stdout, /STUB-INSTALL/);
});

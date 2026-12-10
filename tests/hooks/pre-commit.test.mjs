// hooks/pre-commit-gitleaks: имена с кириллицей и пробелами, регистр в именах секретов (L5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { GIT_ENV, HOOKS, git, gitInit, hasTool, tmpDir, writeFiles } from '../helpers.mjs';

const skip = !hasTool('git') || !hasTool('bash', ['-c', 'exit 0']);

/** Репо с нашим хуком; без gitleaks в PATH хук идёт запасным путём. */
function repo(t) {
  const dir = tmpDir(t, 'ah-precommit-');
  gitInit(dir);
  const hooks = git(dir, 'config', 'core.hooksPath');
  fs.copyFileSync(path.join(HOOKS, 'pre-commit-gitleaks'), path.join(hooks, 'pre-commit'));
  fs.chmodSync(path.join(hooks, 'pre-commit'), 0o755);
  return dir;
}

function commit(dir, files) {
  writeFiles(dir, files);
  git(dir, 'add', '-A');
  return spawnSync('git', ['commit', '-q', '-m', 'test'], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
}

test('pre-commit: ключ с кириллицей и пробелом в имени не проходит', { skip }, (t) => {
  const r = commit(repo(t), { 'docs/мой ключ.pem': 'x\n' });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /учётными данными/);
});

test('pre-commit: .ENV в другом регистре не проходит', { skip }, (t) => {
  const r = commit(repo(t), { 'backend/.ENV': 'X=1\n' });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
});

test('pre-commit: Secrets/ в другом регистре не проходит', { skip }, (t) => {
  const r = commit(repo(t), { 'Secrets/qa-user.json': '{}\n' });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
});

test('pre-commit: обычный файл и .env.example проходят', { skip }, (t) => {
  const r = commit(repo(t), { 'docs/заметка с пробелом.md': '# x\n', '.env.example': 'APP_ENV=dev\n' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

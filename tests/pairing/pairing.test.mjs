// Критерий 6: test-pairing во временном git-репо.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, commitAll, git, gitInit, makeProject, readText, run, writeFiles } from '../helpers.mjs';

const GO_MOD = 'module example.org/remind\n\ngo 1.23\n';

/** Проект с закоммиченной базой на main и веткой feature. */
function repo(t) {
  const dir = makeProject(t, {
    'backend/go.mod': GO_MOD,
    'backend/internal/app/app.go': 'package app\n\nfunc Name() string { return "app" }\n',
    'backend/internal/app/app_test.go': 'package app\n\nimport "testing"\n\nfunc TestName(t *testing.T) {}\n',
  });
  gitInit(dir);
  commitAll(dir, 'chore: база');
  git(dir, 'checkout', '-q', '-b', 'feature');
  return dir;
}

const pairing = (dir) => run('scripts/test-pairing.mjs', [], { cwd: dir });

test('новый .go без _test.go — красный с именем файла', (t) => {
  const dir = repo(t);
  writeFiles(dir, { 'backend/internal/app/extra.go': 'package app\n\nfunc Extra() int { return 1 }\n' });
  commitAll(dir, 'feat: extra код');
  const r = pairing(dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /extra\.go/);
});

test('новый .go с парным _test.go — зелёный', (t) => {
  const dir = repo(t);
  writeFiles(dir, {
    'backend/internal/app/extra.go': 'package app\n\nfunc Extra() int { return 1 }\n',
    'backend/internal/app/extra_test.go': 'package app\n\nimport "testing"\n\nfunc TestExtra(t *testing.T) {}\n',
  });
  commitAll(dir, 'feat: extra код');
  const r = pairing(dir);
  assert.equal(r.code, 0, r.out);
});

test('изменён только go.sum — зелёный (не код)', (t) => {
  const dir = repo(t);
  writeFiles(dir, { 'backend/go.sum': 'example.org/lib v1.0.0 h1:abc=\n' });
  commitAll(dir, 'chore: зависимости');
  assert.equal(pairing(dir).code, 0);
});

test('файл в testdata/ — данные теста, не код: зелёный', (t) => {
  const dir = repo(t);
  writeFiles(dir, { 'backend/internal/app/testdata/sample.go': 'package sample\n' });
  commitAll(dir, 'test: данные');
  assert.equal(pairing(dir).code, 0);
});

test('удаление кода без теста — зелёный', (t) => {
  const dir = repo(t);
  fs.rmSync(path.join(dir, 'backend', 'internal', 'app', 'app.go'));
  commitAll(dir, 'refactor: убрал app.go');
  assert.equal(pairing(dir).code, 0);
});

test('изменение существующего кода с уже имеющимся тестом — зелёный', (t) => {
  const dir = repo(t);
  writeFiles(dir, { 'backend/internal/app/app.go': 'package app\n\nfunc Name() string { return "app2" }\n' });
  commitAll(dir, 'feat: имя');
  assert.equal(pairing(dir).code, 0);
});

test('нет изменений относительно main — зелёный', (t) => {
  const dir = repo(t);
  assert.equal(pairing(dir).code, 0);
});

/** Проект с экраном (frontend templates): база на main, ветка feature. */
function templatesRepo(t) {
  const yaml = readText(path.join(ROOT, 'tests', 'manifest', 'fixtures', 'valid-templates-admin-accounts.yaml'));
  const dir = makeProject(t, {
    'backend/go.mod': GO_MOD,
    'backend/web/templates/index.html': '<main id="screen_index"></main>\n',
    'backend/internal/app/app.go': 'package app\n\nfunc Name() string { return "app" }\n',
    'backend/internal/app/app_test.go': 'package app\n\nimport "testing"\n\nfunc TestName(t *testing.T) {}\n',
  }, yaml);
  gitInit(dir);
  commitAll(dir, 'chore: база');
  git(dir, 'checkout', '-q', '-b', 'feature');
  return dir;
}

test('templates: правка backend/web/templates/x.html на ветке — зелёный (разметку проверяют QA и сквозные тесты)', (t) => {
  const dir = templatesRepo(t);
  writeFiles(dir, { 'backend/web/templates/x.html': '<section id="screen_x"></section>\n' });
  commitAll(dir, 'feat: экран x');
  const r = pairing(dir);
  assert.equal(r.code, 0, r.out);
});

test('templates: правка .go без теста на ветке — красный', (t) => {
  const dir = templatesRepo(t);
  writeFiles(dir, {
    'backend/web/templates/x.html': '<section id="screen_x"></section>\n',
    'backend/internal/app/extra.go': 'package app\n\nfunc Extra() int { return 1 }\n',
  });
  commitAll(dir, 'feat: экран x');
  const r = pairing(dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /extra\.go/);
  assert.doesNotMatch(r.out, /x\.html/);
});

test('[0.2] .py без теста — красный', { skip: 'до версии 0.2: адаптер python не поставляется' }, () => {});
test('[0.3] .php без теста — красный', { skip: 'до версии 0.3: адаптер php не поставляется' }, () => {});
test('[0.4] .ts без теста — красный', { skip: 'до версии 0.4: адаптер vite не поставляется' }, () => {});

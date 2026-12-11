// Критерий 6: test-pairing во временном git-репо.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_YAML_GO_NONE, ROOT, adapterLack, commitAll, git, gitInit, importRepo, makeProject, readText, run, stackReady, writeFiles } from '../helpers.mjs';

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

// ---- Python и PHP: файлы кода и кандидаты тестов — из адаптера стека ----------------------------

const STACK_FILES = {
  python: { base: { 'backend/pyproject.toml': '[project]\nname = "app"\nversion = "0.1.0"\n', 'backend/app/__init__.py': '' }, code: 'app/extra.py', body: 'def extra() -> int:\n    return 1\n' },
  php: { base: { 'backend/composer.json': '{}\n', 'backend/artisan': '<?php\n' }, code: 'app/Support/Extra.php', body: '<?php\n\nnamespace App\\Support;\n\nfinal class Extra {}\n' },
};

function stackRepo(t, id) {
  const yaml = PROJECT_YAML_GO_NONE.replace('backend: { language: go }', `backend: { language: ${id} }`);
  const dir = makeProject(t, STACK_FILES[id].base, yaml);
  gitInit(dir);
  commitAll(dir, 'chore: база');
  git(dir, 'checkout', '-q', '-b', 'feature');
  return dir;
}

for (const id of ['python', 'php']) {
  test(`${id}: новый файл кода без теста — красный с именем файла; с тестом из tests.candidates — зелёный`, async (t) => {
    if (!stackReady(t, id, adapterLack(id))) return;
    const ad = (await importRepo(`scripts/stacks/${id}.mjs`)).default;
    const { code, body } = STACK_FILES[id];
    const red = stackRepo(t, id);
    writeFiles(red, { [`backend/${code}`]: body });
    commitAll(red, 'feat: код без теста');
    const r = pairing(red);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, new RegExp(code.split('/').pop().replace('.', '\\.')));

    const cand = ad.tests.candidates(code);
    assert.ok(cand.length > 0, `${id}: у ${code} нет кандидата теста`);
    assert.ok(ad.tests.isTest(cand[0]), `${id}: кандидат ${cand[0]} не признан тестом`);
    const green = stackRepo(t, id);
    writeFiles(green, { [`backend/${code}`]: body, [`backend/${cand[0]}`]: id === 'php' ? '<?php\n' : 'def test_extra() -> None:\n    pass\n' });
    commitAll(green, 'feat: код с тестом');
    const g = pairing(green);
    assert.equal(g.code, 0, g.out);
  });
}
test('[0.4] .ts без теста — красный', { skip: 'до версии 0.4: адаптер vite не поставляется' }, () => {});

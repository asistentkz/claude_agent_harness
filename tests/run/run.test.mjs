// run.mjs: test --e2e --host URL гоняет сквозные тесты против адреса, не поднимая продукт (шаг 7.5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_YAML_GO_NONE, ROOT, envWithPath, hasTool, makeProject, nodeOnlyPath, readText, run, stackReady, tmpDir } from '../helpers.mjs';

const GO = hasTool('go', ['version']);

test('run.mjs test --e2e --host без адреса — отказ с подсказкой', (t) => {
  const dir = makeProject(t, { 'backend/go.mod': 'module product\n\ngo 1.22\n' });
  const r = run('scripts/run.mjs', ['test', '--e2e', '--host', 'test.example.org'], { cwd: dir });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /--host: нужен адрес/);
});

test('run.mjs test --e2e --host URL: E2E_BASE_URL = адрес, start-local не зовётся', { timeout: 300_000 }, (t) => {
  if (!stackReady(t, 'go', GO ? null : 'нет go')) return;
  const dir = makeProject(t, {
    'backend/go.mod': 'module product\n\ngo 1.22\n',
    'backend/e2e/host_test.go': [
      '//go:build e2e',
      '',
      'package e2e',
      '',
      'import (',
      '\t"os"',
      '\t"testing"',
      ')',
      '',
      'func TestHost(t *testing.T) {',
      '\tif got := os.Getenv("E2E_BASE_URL"); got != "https://test.example.org" {',
      '\t\tt.Fatalf("E2E_BASE_URL = %q", got)',
      '\t}',
      '}',
      '',
    ].join('\n'),
  });
  const r = run('scripts/run.mjs', ['test', '--e2e', '--host', 'https://test.example.org/'], { cwd: dir, timeout: 280_000 });
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /продукт поднят/);
});

const PROD_YAML = readText(path.join(ROOT, 'tests', 'manifest', 'fixtures', 'valid-templates-admin-accounts.yaml'));

test('run.mjs test --e2e --host с боевым адресом (hosts.prod) — отказ, тесты не гоняются', (t) => {
  const dir = makeProject(t, { 'backend/go.mod': 'module product\n\ngo 1.22\n' }, PROD_YAML);
  for (const host of ['https://todo.example.org', 'https://TODO.example.org/', 'http://todo.example.org:8443/x']) {
    const r = run('scripts/run.mjs', ['test', '--e2e', '--host', host], { cwd: dir });
    assert.equal(r.code, 1, `${host}: ${r.out}`);
    assert.match(r.out, /боевой адрес/);
    assert.match(r.out, /healthz/);
  }
});

test('run.mjs test --e2e: только файлы //go:build e2e — без тега go test их не видит', { timeout: 300_000 }, (t) => {
  if (!stackReady(t, 'go', GO ? null : 'нет go')) return;
  const dir = makeProject(t, {
    'backend/go.mod': 'module product\n\ngo 1.22\n',
    'backend/e2e/tag_test.go': '//go:build e2e\n\npackage e2e\n\nimport "testing"\n\nfunc TestTagged(t *testing.T) { t.Log("e2e-tag-ran") }\n',
  });
  const r = run('scripts/run.mjs', ['test', '--e2e', '--host', 'https://test.example.org'], { cwd: dir, timeout: 280_000 });
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /no test files|build constraints exclude all/);
});

// ---- v2: deps, admin-first --login, сквозные тесты через steps.e2e ------------------------------

test('run.mjs deps: у go отдельного шага зависимостей нет — код 0 и пояснение', (t) => {
  const dir = makeProject(t, { 'backend/go.mod': 'module product\n\ngo 1.22\n' });
  const r = run('scripts/run.mjs', ['deps'], { cwd: dir });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /нет отдельного шага зависимостей/);
});

test('run.mjs admin-first без --login — отказ с подсказкой; без базы — отказ', (t) => {
  const dir = makeProject(t, { 'backend/go.mod': 'module product\n\ngo 1.22\n' });
  const none = run('scripts/run.mjs', ['admin-first'], { cwd: dir });
  assert.equal(none.code, 1, none.out);
  assert.match(none.out, /admin-first --login <логин>/);
  const noDb = run('scripts/run.mjs', ['admin-first', '--login', 'anna'], { cwd: dir });
  assert.equal(noDb.code, 1, noDb.out);
  assert.match(noDb.out, /storage\.type не postgres/);
});

test('run.mjs без команды — справка называет deps и admin-first', (t) => {
  const dir = makeProject(t, { 'backend/go.mod': 'module product\n\ngo 1.22\n' });
  const r = run('scripts/run.mjs', [], { cwd: dir });
  assert.equal(r.code, 1);
  assert.match(r.out, /deps/);
  assert.match(r.out, /admin-first --login/);
});

test('run.mjs: сквозные тесты берутся из steps.e2e адаптера, а не из кода ядра', () => {
  const text = readText(path.join(ROOT, 'scripts', 'run.mjs'));
  assert.match(text, /steps\?\.e2e/);
  assert.doesNotMatch(text, /'-tags', 'e2e'/, 'команда Go в ядре — утечка стека');
});

// ---- deps перед fmt и перед созданием QA-пользователя -------------------------------------------------

/** Подставной uv: копия node под именем uv — `uv sync --locked` падает с кодом 1 (node не находит модуль «sync»). */
function fakeUvEnv(t) {
  const bin = tmpDir(t, 'ah-fake-uv-');
  const exe = path.join(bin, process.platform === 'win32' ? 'uv.exe' : 'uv');
  // Windows: жёсткая ссылка на работающий node.exe не удаляется (EPERM), поэтому копия.
  if (process.platform === 'win32') fs.copyFileSync(process.execPath, exe);
  else {
    try {
      fs.linkSync(process.execPath, exe);
    } catch {
      fs.copyFileSync(process.execPath, exe);
    }
  }
  return envWithPath([bin, nodeOnlyPath()].join(path.delimiter), { AH_TOOLS_PATH_ONLY: '1' });
}

const PY_NONE = PROJECT_YAML_GO_NONE.replace(/backend: \{ language: \w+ \}/, 'backend: { language: python }');

test('run.mjs fmt: сначала зависимости (uv sync --locked), упали — форматирование не запускается', (t) => {
  const dir = makeProject(t, { 'backend/pyproject.toml': '[project]\nname = "x"\n' }, PY_NONE);
  const r = run('scripts/run.mjs', ['fmt'], { cwd: dir, env: fakeUvEnv(t) });
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /зависимости: uv sync --locked не прошёл/);
});

test('qa/login.mjs --create: сначала зависимости стека, упали — пользователь не создаётся, причина названа', (t) => {
  const yaml = readText(path.join(ROOT, 'tests', 'manifest', 'fixtures', 'valid-templates-admin-accounts.yaml'))
    .replace(/backend: \{ language: \w+ \}/, 'backend: { language: python }');
  const dir = makeProject(t, { 'backend/pyproject.toml': '[project]\nname = "x"\n' }, yaml);
  const r = run('scripts/qa/login.mjs', ['--create'], { cwd: dir, env: fakeUvEnv(t) });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /зависимости не поставились: uv sync --locked/);
});

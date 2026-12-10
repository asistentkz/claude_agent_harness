// run.mjs: test --e2e --host URL гоняет сквозные тесты против адреса, не поднимая продукт (шаг 7.5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { ROOT, hasTool, makeProject, readText, run } from '../helpers.mjs';

const GO = hasTool('go', ['version']);

test('run.mjs test --e2e --host без адреса — отказ с подсказкой', (t) => {
  const dir = makeProject(t, { 'backend/go.mod': 'module product\n\ngo 1.22\n' });
  const r = run('scripts/run.mjs', ['test', '--e2e', '--host', 'test.example.org'], { cwd: dir });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /--host: нужен адрес/);
});

test('run.mjs test --e2e --host URL: E2E_BASE_URL = адрес, start-local не зовётся', { timeout: 300_000 }, (t) => {
  if (!GO) {
    t.skip('не проверено: нет go');
    return;
  }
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
  if (!GO) {
    t.skip('не проверено: нет go');
    return;
  }
  const dir = makeProject(t, {
    'backend/go.mod': 'module product\n\ngo 1.22\n',
    'backend/e2e/tag_test.go': '//go:build e2e\n\npackage e2e\n\nimport "testing"\n\nfunc TestTagged(t *testing.T) { t.Log("e2e-tag-ran") }\n',
  });
  const r = run('scripts/run.mjs', ['test', '--e2e', '--host', 'https://test.example.org'], { cwd: dir, timeout: 280_000 });
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /no test files|build constraints exclude all/);
});

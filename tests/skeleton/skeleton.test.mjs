// Критерий 3: каркас Go в пустой папке — validate-manifest и ah-check зелёные без warn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  PROJECT_YAML_GO_NONE, ROOT, commitAll, copyDir, gitInit, hasTool, parseJsonOut, run, tmpDir, writeFiles,
} from '../helpers.mjs';

const LONG = 20 * 60_000;
const GO = hasTool('go', ['version']);
const PSQL = hasTool('psql', ['--version']);
const BACKEND = path.join(ROOT, 'templates', 'backend-go');
const PROJECT = path.join(ROOT, 'templates', 'project');
const TEMPLATES_FIXTURE = path.join(ROOT, 'tests', 'manifest', 'fixtures', 'valid-templates-admin-accounts.yaml');

function skeleton(t, yaml) {
  assert.ok(fs.existsSync(BACKEND), 'нет templates/backend-go');
  assert.ok(fs.existsSync(PROJECT), 'нет templates/project');
  const dir = tmpDir(t, 'ah-skel-');
  copyDir(PROJECT, dir);
  copyDir(BACKEND, path.join(dir, 'backend'));
  writeFiles(dir, { 'project.yaml': yaml });
  gitInit(dir);
  commitAll(dir, 'chore: каркас');
  return dir;
}

function greenWithoutWarn(dir) {
  const v = run('scripts/validate-manifest.mjs', [path.join(dir, 'project.yaml'), '--json'], { cwd: dir });
  const vres = parseJsonOut(v, 'validate-manifest');
  assert.equal(v.code, 0, v.out);
  assert.deepEqual(vres.warnings, [], 'validate-manifest: предупреждений быть не должно');

  const c = run('scripts/ah-check.mjs', ['--json'], { cwd: dir, timeout: LONG });
  const cres = parseJsonOut(c, 'ah-check');
  assert.equal(c.code, 0, c.out);
  const notOk = cres.steps.filter((s) => s.status !== 'ok' && s.status !== 'skip');
  assert.deepEqual(notOk, [], 'ah-check: все шаги зелёные, без warn');
}

test('каркас без экрана (go + none + storage none): зелёный без warn', { timeout: LONG }, (t) => {
  if (!GO) {
    t.skip('не проверено: нет go');
    return;
  }
  greenWithoutWarn(skeleton(t, PROJECT_YAML_GO_NONE));
});

test('каркас с экраном (templates + own-accounts + postgres): зелёный без warn', { timeout: LONG }, (t) => {
  if (!GO) {
    t.skip('не проверено: нет go');
    return;
  }
  if (!PSQL) {
    t.skip('не проверено: нет PostgreSQL');
    return;
  }
  greenWithoutWarn(skeleton(t, fs.readFileSync(TEMPLATES_FIXTURE, 'utf8')));
});

test('каркас Go: go.mod в корне шаблона, tools/go.mod для линтера и govulncheck', () => {
  assert.ok(fs.existsSync(path.join(BACKEND, 'go.mod')));
  assert.ok(fs.existsSync(path.join(BACKEND, 'tools', 'go.mod')));
  const tools = fs.readFileSync(path.join(BACKEND, 'tools', 'go.mod'), 'utf8');
  assert.match(tools, /golangci-lint/);
  assert.match(tools, /govulncheck/);
});

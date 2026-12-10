// scripts/lib/project.mjs: корень проекта по маркеру harness: agent-harness.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FOREIGN_PROJECT_YAML, PROJECT_YAML_GO_NONE, importRepo, tmpDir, writeFiles } from '../helpers.mjs';

const real = (p) => (p === null ? null : fs.realpathSync(p));

async function lib() {
  return importRepo('scripts/lib/project.mjs');
}

test('HARNESS_MARKER = "harness: agent-harness"', async () => {
  const { HARNESS_MARKER } = await lib();
  assert.equal(HARNESS_MARKER, 'harness: agent-harness');
});

test('findProjectRoot находит корень вверх от вложенного каталога', async (t) => {
  const { findProjectRoot } = await lib();
  const dir = tmpDir(t);
  writeFiles(dir, { 'project.yaml': PROJECT_YAML_GO_NONE, 'backend/internal/app/x.go': 'package app\n' });
  assert.equal(real(findProjectRoot(path.join(dir, 'backend', 'internal', 'app'))), real(dir));
  assert.equal(real(findProjectRoot(dir)), real(dir));
});

test('чужой project.yaml без маркера проектом не считается', async (t) => {
  const { findProjectRoot } = await lib();
  const dir = tmpDir(t);
  writeFiles(dir, { 'project.yaml': FOREIGN_PROJECT_YAML, 'sub/a.txt': 'x' });
  assert.equal(findProjectRoot(path.join(dir, 'sub')), null);
});

test('чужой project.yaml внутри проекта пропускается, поиск идёт выше', async (t) => {
  const { findProjectRoot } = await lib();
  const dir = tmpDir(t);
  writeFiles(dir, {
    'project.yaml': PROJECT_YAML_GO_NONE,
    'vendor/tool/project.yaml': FOREIGN_PROJECT_YAML,
    'vendor/tool/src/a.txt': 'x',
  });
  assert.equal(real(findProjectRoot(path.join(dir, 'vendor', 'tool', 'src'))), real(dir));
});

test('маркер с другим значением (agent-harness-x) не подходит', async (t) => {
  const { findProjectRoot } = await lib();
  const dir = tmpDir(t);
  writeFiles(dir, { 'project.yaml': 'schema_version: 1\nharness: agent-harness-x\n' });
  assert.equal(findProjectRoot(dir), null);
});

test('маркер в закомментированной строке не подходит', async (t) => {
  const { findProjectRoot } = await lib();
  const dir = tmpDir(t);
  writeFiles(dir, { 'project.yaml': '# harness: agent-harness\nharness: other\n' });
  assert.equal(findProjectRoot(dir), null);
});

test('маркер не на первой строке (после schema_version и комментария) подходит', async (t) => {
  const { findProjectRoot } = await lib();
  const dir = tmpDir(t);
  writeFiles(dir, { 'project.yaml': '# паспорт проекта\nschema_version: 1\nharness: agent-harness\nid: x-y\n' });
  assert.equal(real(findProjectRoot(dir)), real(dir));
});

test('нет project.yaml нигде вверх — null', async (t) => {
  const { findProjectRoot } = await lib();
  const dir = tmpDir(t);
  fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
  assert.equal(findProjectRoot(path.join(dir, 'a', 'b')), null);
});

// Критерий 12: hooks/ah-guard.mjs на payload PreToolUse из tests/guard/cases/*.json.
//
// Формат случая: { name, where: project|outside|foreign, tool_name, tool_input, expect: 0|2 }.
// В строках tool_input метка {root}/… заменяется путём во временном каталоге.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FOREIGN_PROJECT_YAML, PROJECT_YAML_GO_NONE, commitAll, git, gitInit, hasTool, run, tmpDir, writeFiles } from '../helpers.mjs';

const CASES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cases');
const cases = fs
  .readdirSync(CASES_DIR)
  .filter((f) => f.endsWith('.json'))
  .flatMap((f) => JSON.parse(fs.readFileSync(path.join(CASES_DIR, f), 'utf8')).map((c) => ({ ...c, file: f })));

/** Каталог нужного вида с .env и ловушкой — их создаёт тест, в репо их нет. */
function place(t, where) {
  const dir = tmpDir(t, `ah-guard-${where}-`);
  const files = {
    '.env': 'APP_ENV=dev\n',
    'qa/_lovushka.json': '{"scenario":"lovushka"}\n',
    'secrets/qa-user.json': '{}\n',
    'backend/x.go': 'package x\n',
    'docs/README.md': '# Документы\n',
  };
  if (where === 'project') files['project.yaml'] = PROJECT_YAML_GO_NONE;
  if (where === 'foreign') files['project.yaml'] = FOREIGN_PROJECT_YAML;
  writeFiles(dir, files);
  return dir;
}

function substitute(value, root) {
  if (typeof value === 'string' && value.startsWith('{root}/')) {
    return path.join(root, ...value.slice('{root}/'.length).split('/'));
  }
  if (typeof value === 'string') {
    // {root} внутри команды — путь с /, {name} — имя каталога проекта (для cwd выше проекта)
    return value.replaceAll('{root}', root.split(path.sep).join('/')).replaceAll('{name}', path.basename(root));
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, root));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, root)]));
  }
  return value;
}

/** Каталог вызова: cwd случая задаётся от корня ("backend", ".."). */
const cwdOf = (c, root) => (c.cwd ? path.resolve(root, c.cwd) : root);

test('случаев guard достаточно: блокировки и пропуски по каждой группе', () => {
  assert.ok(cases.filter((c) => c.expect === 2).length >= 30);
  assert.ok(cases.filter((c) => c.expect === 0).length >= 15);
  for (const c of cases) assert.ok([0, 2].includes(c.expect), `${c.file}: ${c.name}`);
});

for (const c of cases) {
  test(`ah-guard [${c.file}] ${c.name} → ${c.expect}`, (t) => {
    const root = place(t, c.where);
    const payload = {
      session_id: 'test',
      hook_event_name: 'PreToolUse',
      cwd: cwdOf(c, root),
      tool_name: c.tool_name,
      tool_input: substitute(c.tool_input, root),
    };
    const env = { ...process.env };
    delete env.AGENT_HARNESS_PUSH_OK;
    const r = run('hooks/ah-guard.mjs', [], { cwd: cwdOf(c, root), input: JSON.stringify(payload), env });
    assert.equal(r.code, c.expect, `код выхода\n${r.out}`);
    if (c.expect === 2) assert.ok(r.stderr.trim().length > 0, 'блокировка должна объяснять причину в stderr');
    if (c.where !== 'project') {
      assert.equal(r.stdout.trim(), '', 'вне проекта хук молчит (stdout)');
      assert.equal(r.stderr.trim(), '', 'вне проекта хук молчит (stderr)');
    }
  });
}

test('AGENT_HARNESS_PUSH_OK не снимает запрет push в main (механизма нет)', (t) => {
  const root = place(t, 'project');
  const payload = { cwd: root, tool_name: 'Bash', tool_input: { command: 'git push origin main' } };
  const r = run('hooks/ah-guard.mjs', [], {
    cwd: root,
    input: JSON.stringify(payload),
    env: { ...process.env, AGENT_HARNESS_PUSH_OK: '1' },
  });
  assert.equal(r.code, 2);
});

test('файловый инструмент: корень ищется от пути файла, а не от cwd', (t) => {
  const project = place(t, 'project');
  const outside = place(t, 'outside');
  const payload = { cwd: outside, tool_name: 'Write', tool_input: { file_path: path.join(project, '.env'), content: 'X=1' } };
  const r = run('hooks/ah-guard.mjs', [], { cwd: outside, input: JSON.stringify(payload) });
  assert.equal(r.code, 2);
});

test('payload не JSON — хук не мешает (0)', (t) => {
  const root = place(t, 'project');
  const r = run('hooks/ah-guard.mjs', [], { cwd: root, input: 'не json' });
  assert.equal(r.code, 0);
});

test('payload с меткой BOM от PowerShell разбирается', (t) => {
  const root = place(t, 'project');
  const payload = { cwd: root, tool_name: 'Bash', tool_input: { command: 'git push origin main' } };
  const r = run('hooks/ah-guard.mjs', [], { cwd: root, input: `﻿${JSON.stringify(payload)}` });
  assert.equal(r.code, 2);
});

/** Вызов хука с payload для проекта root. */
function guard(root, toolName, toolInput, cwd = root) {
  const payload = { cwd, tool_name: toolName, tool_input: toolInput };
  return run('hooks/ah-guard.mjs', [], { cwd, input: JSON.stringify(payload) });
}

test('M3: git push origin HEAD с ветки main блокируется, с рабочей ветки — нет', { skip: !hasTool('git') }, (t) => {
  const root = place(t, 'project');
  gitInit(root);
  commitAll(root, 'init');
  assert.equal(guard(root, 'Bash', { command: 'git push origin HEAD' }).code, 2);
  assert.equal(guard(root, 'Bash', { command: 'git push origin @' }).code, 2);
  git(root, 'switch', '-q', '-c', 'feature/x');
  assert.equal(guard(root, 'Bash', { command: 'git push origin HEAD' }).code, 0);
});

test('M3: switch -C / checkout -B поверх существующей ветки блокируется, новая ветка — нет', { skip: !hasTool('git') }, (t) => {
  const root = place(t, 'project');
  gitInit(root);
  commitAll(root, 'init');
  git(root, 'branch', 'feature/old');
  assert.equal(guard(root, 'Bash', { command: 'git switch -C feature/old' }).code, 2);
  assert.equal(guard(root, 'Bash', { command: 'git checkout -B feature/old' }).code, 2);
  assert.equal(guard(root, 'Bash', { command: 'git switch -C feature/new' }).code, 0);
});

test('M5: на win32/darwin регистр в пути не обходит защиту', { skip: !['win32', 'darwin'].includes(process.platform) }, (t) => {
  const root = place(t, 'project');
  assert.equal(guard(root, 'Read', { file_path: path.join(root, '.ENV') }).code, 2);
  assert.equal(guard(root, 'Write', { file_path: path.join(root, 'QA', '_Lovushka.json'), content: '{}' }).code, 2);
  assert.equal(guard(root, 'Write', { file_path: path.join(root, '00-STATUS.md'), content: 'x' }).code, 2);
  assert.equal(guard(root, 'Bash', { command: 'echo x > 00-Status.md' }).code, 2);
  assert.equal(guard(root, 'Read', { file_path: path.join(root, 'SECRETS', 'qa-user.json') }).code, 2);
});

test('M5: символическая ссылка (junction) на secrets/ не обходит защиту', (t) => {
  const root = place(t, 'project');
  const link = path.join(root, 'docs', 'lnk');
  try {
    fs.symlinkSync(path.join(root, 'secrets'), link, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (e) {
    t.skip(`ссылку создать нельзя: ${e.code}`);
    return;
  }
  assert.equal(guard(root, 'Read', { file_path: path.join(link, 'qa-user.json') }).code, 2);
  assert.equal(guard(root, 'Bash', { command: 'cat docs/lnk/qa-user.json' }).code, 2);
  assert.equal(guard(root, 'Read', { file_path: path.join(root, 'docs', 'README.md') }).code, 0);
});

test('R3: широкий глоб Grep блокируется, если на диске есть файл с ключами, который он откроет', (t) => {
  const root = place(t, 'project');
  for (const g of ['*.json', '**/*.json', '*.{ts,json}']) assert.equal(guard(root, 'Grep', { pattern: 'x', path: root, glob: g }).code, 0, g);
  writeFiles(root, { 'credentials.json': '{}\n', 'backend/certs/tls.pem': 'x\n' });
  for (const g of ['*.json', '**/*.json', '*.{ts,json}', 'backend/**/*', 'backend/**']) {
    assert.equal(guard(root, 'Grep', { pattern: 'x', path: root, glob: g }).code, 2, g);
  }
  assert.equal(guard(root, 'Grep', { pattern: 'x', path: path.join(root, 'backend'), glob: '**/*.pem' }).code, 2);
  assert.equal(guard(root, 'Grep', { pattern: 'x', path: root, glob: '*.go' }).code, 0);
  assert.equal(guard(root, 'Grep', { pattern: 'x', path: path.join(root, 'docs'), glob: '*.json' }).code, 0);
});

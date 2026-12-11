// Общие помощники тестов харнесса: временные каталоги, запуск скриптов, подставной exec, git.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SCRIPTS = path.join(ROOT, 'scripts');
export const HOOKS = path.join(ROOT, 'hooks');

/** Временный каталог; удаляется после теста, если передан контекст t. */
export function tmpDir(t, prefix = 'ah-test-') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  if (t && typeof t.after === 'function') {
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
  }
  return dir;
}

/** Пишет набор файлов { 'a/b.txt': 'текст' } относительно dir (пути с /). */
export function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

export function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

export function copyDir(src, dst) {
  fs.cpSync(src, dst, { recursive: true });
}

/** Копия env без переменной PATH в любом регистре (на Windows она зовётся Path). */
export function envWithout(names, base = process.env) {
  const out = {};
  const drop = names.map((n) => n.toLowerCase());
  for (const [k, v] of Object.entries(base)) {
    if (!drop.includes(k.toLowerCase())) out[k] = v;
  }
  return out;
}

/** env без CI: на GitHub Actions CI=true включает режим CI в ah-check; тест, которому он нужен, задаёт его сам. */
export const TEST_ENV = envWithout(['CI']);

/** env с подменённым PATH. */
export function envWithPath(pathValue, extra = {}) {
  return { ...envWithout(['PATH'], TEST_ENV), PATH: pathValue, ...extra };
}

/** PATH, в котором есть только каталог текущего node (нет go, git, gh). */
export function nodeOnlyPath() {
  return path.dirname(process.execPath);
}

/**
 * Запуск скрипта харнесса: run('scripts/ah-check.mjs', ['--json'], { cwd }).
 * Возвращает { code, stdout, stderr, out } (out = stdout + stderr).
 */
export function run(scriptRel, args = [], { cwd = ROOT, env = TEST_ENV, input, timeout = 120_000 } = {}) {
  const script = path.join(ROOT, ...scriptRel.split('/'));
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd,
    env: { ...env, NO_COLOR: '1' },
    input,
    encoding: 'utf8',
    timeout,
    maxBuffer: 64 * 1024 * 1024,
  });
  const stdout = r.stdout ?? '';
  const stderr = r.stderr ?? '';
  return { code: r.status, signal: r.signal, stdout, stderr, out: `${stdout}\n${stderr}` };
}

/** Асинхронный запуск — для проверки параллельных вызовов. */
export function runAsync(scriptRel, args = [], { cwd = ROOT, env = process.env } = {}) {
  const script = path.join(ROOT, ...scriptRel.split('/'));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env: { ...env, NO_COLOR: '1' } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr, out: `${stdout}\n${stderr}` }));
  });
}

/** Разбор JSON-вывода скрипта с понятной ошибкой, если вывода нет. */
export function parseJsonOut(r, what = 'скрипт') {
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Error(`${what}: ожидался JSON в stdout, код ${r.code}\n--- stdout\n${r.stdout}\n--- stderr\n${r.stderr}`);
  }
}

/** Импорт модуля харнесса по пути от корня репо. Нет файла — тест красный. */
export async function importRepo(rel) {
  return import(pathToFileURL(path.join(ROOT, ...rel.split('/'))).href);
}

/** Пакет yaml из scripts/package.json (тесты своих зависимостей не имеют). */
export function loadYaml() {
  const req = createRequire(path.join(SCRIPTS, 'package.json'));
  return req('yaml');
}

/**
 * Подставной exec для прогонщиков: handler(cmd, args, opts) возвращает
 * { code, stdout, stderr } или строку 'ENOENT' (инструмента нет).
 * Все вызовы складываются в exec.calls.
 */
export function fakeExec(handler) {
  const exec = async (cmd, args = [], opts = {}) => {
    exec.calls.push({ cmd, args, opts });
    const r = await handler(cmd, args, opts);
    if (r === 'ENOENT') {
      const error = Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: 'ENOENT' });
      return { code: null, stdout: '', stderr: '', error };
    }
    return { code: 0, stdout: '', stderr: '', ...r };
  };
  exec.calls = [];
  return exec;
}

/** Есть ли инструмент в окружении теста. */
export function hasTool(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000 });
  return r.status === 0;
}

// ---- git во временных репо ---------------------------------------------

export const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Тест',
  GIT_AUTHOR_EMAIL: 'test@example.org',
  GIT_COMMITTER_NAME: 'Тест',
  GIT_COMMITTER_EMAIL: 'test@example.org',
  GIT_CONFIG_NOSYSTEM: '1',
};

export function git(dir, ...args) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** git init с веткой main и пустым каталогом хуков (глобальные хуки машины не мешают). */
export function gitInit(dir) {
  git(dir, 'init', '-q', '-b', 'main');
  const hooks = path.join(dir, '.git', 'empty-hooks');
  fs.mkdirSync(hooks, { recursive: true });
  git(dir, 'config', 'core.hooksPath', hooks);
  git(dir, 'config', 'core.autocrlf', 'false');
  git(dir, 'config', 'commit.gpgsign', 'false');
}

export function commitAll(dir, message) {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', message);
}

// ---- снимки дерева -------------------------------------------------------

export function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Map 'отн/путь' → sha256 для всех файлов дерева; filter(rel) → false исключает файл. */
export function hashTree(dir, filter = () => true) {
  const out = new Map();
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const full = path.join(d, name);
      const rel = path.relative(dir, full).split(path.sep).join('/');
      const st = fs.statSync(full);
      if (st.isDirectory()) walk(full);
      else if (filter(rel)) out.set(rel, sha256(full));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

// ---- манифесты -----------------------------------------------------------

/** Минимальный проект без экрана; приёмщик не автор, поэтому без предупреждений. */
export const PROJECT_YAML_GO_NONE = `schema_version: 1
harness: agent-harness
id: remind-bot
name: Напоминалка
description: Бот присылает напоминания по расписанию из таблицы.
owner: { name: Иван, contact: ivan@example.org }
repo: https://github.com/example/remind-bot
kit: mvp
scope: zadacha
backend: { language: go }
frontend: { kind: none }
storage: { type: none }
auth: service-token
languages: [ru]
customer: { name: Мария, contact: maria@example.org }
acceptor: { name: Мария, contact: maria@example.org, role: заказчик }
hosting: { kind: local-demo, acceptance: local-demo }
`;

/** project.yaml чужого инструмента: такого же имени, но без маркера. */
export const FOREIGN_PROJECT_YAML = `name: other-tool
harness: other
`;

/** Создаёт проект харнесса во временном каталоге. */
export function makeProject(t, files = {}, yaml = PROJECT_YAML_GO_NONE) {
  const dir = tmpDir(t, 'ah-proj-');
  writeFiles(dir, { 'project.yaml': yaml, ...files });
  return dir;
}

/** Строка шага на доске: { status, proof } из раздела «Доска» (или из всего файла). */
export function boardRow(text, step) {
  const esc = step.replace(/\./g, '\\.');
  const re = new RegExp(`^\\|\\s*${esc}\\s*\\|(.*)$`, 'm');
  const start = text.indexOf('## Доска');
  let section = text;
  if (start !== -1) {
    const rest = text.slice(start + 1);
    const next = rest.search(/\n## /);
    section = next === -1 ? rest : rest.slice(0, next);
  }
  const m = re.exec(section) ?? re.exec(text);
  if (!m) return null;
  const cells = m[1].split('|').map((c) => c.trim());
  return { title: cells[0], status: cells[1], proof: cells[2] ?? '' };
}

// ---- стеки: пропуск «не проверено» локально, провал при AH_REQUIRE_STACK ------------------------

const listEnv = (name) => String(process.env[name] ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Стеки, отсутствие которых — провал (CI: AH_REQUIRE_STACK=python или go,php). */
export const REQUIRED_STACKS = listEnv('AH_REQUIRE_STACK');

/** Задание CI гоняет только эти стеки (AH_ONLY_STACK=php; none — ни одного: задание core). Пусто — все. */
export const ONLY_STACKS = listEnv('AH_ONLY_STACK');

/**
 * Можно ли проверять стек id: lack — причина, почему нельзя (null — можно).
 * Локально — t.skip('не проверено: …'), при AH_REQUIRE_STACK=<id> — провал теста. Возвращает true, если можно идти дальше.
 * Стек вне AH_ONLY_STACK — skip «другое задание CI».
 */
export function stackReady(t, id, lack) {
  if (ONLY_STACKS.length && !ONLY_STACKS.includes(id)) {
    t.skip(`стек ${id} проверяет другое задание CI (AH_ONLY_STACK=${ONLY_STACKS.join(',')})`);
    return false;
  }
  if (!lack) return true;
  if (REQUIRED_STACKS.includes(id)) assert.fail(`стек ${id} обязателен (AH_REQUIRE_STACK), но ${lack}`);
  t.skip(`не проверено: ${lack}`);
  return false;
}

/** Причина, почему адаптера стека нет (файл scripts/stacks/<id>.mjs), или null. */
export function adapterLack(id) {
  return fs.existsSync(path.join(SCRIPTS, 'stacks', `${id}.mjs`)) ? null : `адаптер ${id} не поставлен (scripts/stacks/${id}.mjs)`;
}

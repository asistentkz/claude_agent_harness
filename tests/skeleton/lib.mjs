// Общее для тестов каркасов: реестр стеков tests/skeleton/stacks/<id>.mjs, проект из каркаса, проверка рантайма,
// свежая база PostgreSQL от AH_TEST_PG_URL, запуск сервера командами адаптера и HTTP-клиент с cookie.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PROJECT_YAML_GO_NONE, ROOT, REQUIRED_STACKS, TEST_ENV, copyDir, importRepo, tmpDir, writeFiles } from '../helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { findKnown, osKey, toolDirs, withPath } = await importRepo('scripts/lib/tools.mjs');
const { findFreePort } = await importRepo('scripts/dev/port.mjs');
const { generatedSpec, generateValue } = await importRepo('scripts/init-env.mjs');

export const TEMPLATES_YAML = fs.readFileSync(path.join(ROOT, 'tests', 'manifest', 'fixtures', 'valid-templates-admin-accounts.yaml'), 'utf8');

/**
 * Реестр: каждый файл stacks/<id>.mjs — `export default { id, template, pages, css, forbidden, csrfField?, lack?, env?, dbTest? }`.
 * Файл появляется вместе с каркасом (пакеты B и C) — тесты подхватывают его сами.
 */
export async function loadStacks() {
  const dir = path.join(HERE, 'stacks');
  const out = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.mjs')).sort()) {
    const entry = (await import(pathToFileURL(path.join(dir, f)).href)).default;
    assert.equal(entry.id, f.replace(/\.mjs$/, ''), `tests/skeleton/stacks/${f}: id не совпадает с именем файла`);
    let adapter = null;
    try {
      adapter = (await importRepo(`scripts/stacks/${entry.id}.mjs`)).default;
    } catch { /* адаптера ещё нет — тест скажет */ }
    out.push({ ...entry, adapter, dir: path.join(ROOT, ...entry.template.split('/')) });
  }
  return out;
}

export const yamlFor = (id, base = PROJECT_YAML_GO_NONE) => base.replace(/backend: \{ language: \w+ \}/, `backend: { language: ${id} }`);

/** Чего не хватает для запуска стека (адаптер, рантайм по doctor без when) или null. */
export function runtimeLack(stack) {
  if (!stack.adapter) return `адаптер ${stack.id} не поставлен (scripts/stacks/${stack.id}.mjs)`;
  if (!fs.existsSync(stack.dir)) return `нет каркаса ${stack.template}`;
  if (typeof stack.lack === 'function') {
    const why = stack.lack();
    if (why) return why;
  }
  return toolLack(stack.adapter);
}

/** Рантайм адаптера по doctor (требования без when, с известными папками и needs-порядком): «нет uv» или null. */
export function toolLack(adapter) {
  const env = { ...process.env, ...withPath(toolDirs([adapter])) };
  for (const req of adapter.doctor.filter((d) => !d.when)) {
    const at = findKnown(req, { os: osKey() });
    const r = spawnSync(at ?? req.cmd[0], req.cmd.slice(1), { env, encoding: 'utf8', timeout: 60_000 });
    if (r.status !== 0) return `нет ${req.id}`;
  }
  return null;
}

/** Проект: templates/project + каркас в backend/ + project.yaml. */
export function projectFrom(t, stack, yaml) {
  const dir = tmpDir(t, `ah-${stack.id}-`);
  copyDir(path.join(ROOT, 'templates', 'project'), dir);
  copyDir(stack.dir, path.join(dir, 'backend'));
  writeFiles(dir, { 'project.yaml': yaml });
  return dir;
}

// ---- PostgreSQL ------------------------------------------------------------------

export const PG_URL = process.env.AH_TEST_PG_URL ?? '';
export const DB_REQUIRED = process.env.AH_REQUIRE_DB === '1';

function psqlBin() {
  const r = spawnSync('psql', ['--version'], { encoding: 'utf8' });
  return r.status === 0 ? 'psql' : findKnown({ id: 'psql' }, { os: osKey() });
}

/** Нет базы для тестов — причина; при AH_REQUIRE_DB=1 — провал вместо пропуска. */
export function dbReady(t) {
  const lack = !PG_URL ? 'нет AH_TEST_PG_URL (база для тестов)' : !psqlBin() ? 'нет psql' : null;
  if (!lack) return true;
  if (DB_REQUIRED) assert.fail(`база обязательна (AH_REQUIRE_DB=1), но ${lack}`);
  t.skip(`не проверено: ${lack}`);
  return false;
}

let dbSeq = 0;

/** Отдельная база на тест (CREATE DATABASE от AH_TEST_PG_URL), после теста — DROP. URL — того же сервера. */
export function freshDb(t, label) {
  const psql = psqlBin();
  dbSeq += 1;
  const name = `ah_${label.replace(/\W/g, '_')}_${process.pid}_${dbSeq}`.toLowerCase().slice(0, 60);
  const sql = (q) => spawnSync(psql, ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', PG_URL, '-c', q], { encoding: 'utf8', timeout: 60_000 });
  const r = sql(`CREATE DATABASE "${name}"`);
  assert.equal(r.status, 0, `CREATE DATABASE не прошёл: ${r.stderr}`);
  t.after(() => sql(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
  const u = new URL(PG_URL);
  u.pathname = `/${name}`;
  if (!u.searchParams.has('sslmode')) u.searchParams.set('sslmode', 'disable');
  return u.toString();
}

// ---- сервер командами адаптера ---------------------------------------------------

/** Значения env.generated адаптера, кроме баз: SESSION_SECRET, APP_KEY… — как их породит init-env. */
export function generatedEnv(adapter) {
  const out = {};
  for (const g of adapter.env?.generated ?? []) {
    const s = generatedSpec(g);
    if (!/DATABASE_URL$/.test(s.name)) out[s.name] = generateValue(s);
  }
  return out;
}

const cleanEnv = (unset = []) => {
  const env = { ...TEST_ENV };
  for (const k of ['DATABASE_URL', 'TEST_DATABASE_URL', 'QA_DATABASE_URL', 'NO_DATABASE', 'APP_ENV', ...unset]) delete env[k];
  return env;
};

/** Окружение команды адаптера: чистое (без чужих баз), PATH рантайма, env команды, extra; unset — убрать. */
export function cmdEnv(adapter, c, extra = {}, unset = []) {
  const env = { ...cleanEnv(), ...withPath(toolDirs([adapter])), ...(c.env ?? {}), ...extra };
  for (const k of unset) delete env[k];
  return env;
}

/** Синхронная команда адаптера в backend/ проекта: { code, out }. */
export function runCmd(project, adapter, c, extra = {}, unset = [], timeout = 10 * 60_000) {
  const r = spawnSync(c.cmd, c.args ?? [], { cwd: path.join(project, adapter.root), env: cmdEnv(adapter, c, extra, unset), encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}`, error: r.error };
}

/** Зависимости стека (steps.deps) — до сервера и миграций. */
export function installDeps(project, adapter) {
  for (const c of adapter.steps?.deps ?? []) {
    const r = runCmd(project, adapter, c);
    assert.equal(r.code, 0, `${c.cmd} ${(c.args ?? []).join(' ')} не прошёл:\n${r.out.slice(-3000)}`);
  }
}

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try { process.kill(pid, 'SIGKILL'); } catch { /* уже нет */ }
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// страховка: что бы ни случилось с тестом, запущенные серверы не переживают процесс тестов
const RUNNING = new Set();
process.on('exit', () => { for (const stop of RUNNING) stop(); });

/**
 * Сервер командой run.serve(addr): { base, admin, ready, stop, log, exited }.
 * env — добавочное (база или NO_DATABASE задаёт вызывающий), unset — убрать из окружения.
 */
export async function startServer(t, project, adapter, { env = {}, unset = [], waitHealth = true } = {}) {
  const port = await findFreePort(20000 + Math.floor(Math.random() * 20000));
  const adminPort = adapter.run.adminPort ? await findFreePort(port + 1) : null;
  const c = adapter.run.serve({ host: '127.0.0.1', port, adminPort });
  // вывод — в файл, процесс отвязан от цикла событий: иначе открытые трубы держат файл тестов живым
  const logFile = path.join(project, `.server-${port}.log`);
  const fd = fs.openSync(logFile, 'a');
  const child = spawn(c.cmd, c.args ?? [], {
    cwd: path.join(project, adapter.root),
    env: cmdEnv(adapter, c, { APP_ENV: 'dev', ...env }, unset),
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', fd, fd],
  });
  fs.closeSync(fd);
  child.unref();
  const readLog = () => {
    try {
      return fs.readFileSync(logFile, 'utf8');
    } catch {
      return '';
    }
  };
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  let alive = true;
  exited.then(() => { alive = false; });
  const stop = () => {
    if (alive) killTree(child.pid);
    alive = false;
  };
  RUNNING.add(stop);
  t.after(stop);
  const base = `http://127.0.0.1:${port}`;
  const admin = adminPort ? `http://127.0.0.1:${adminPort}` : null;
  const ready = adapter.run.ready ? new URL(adapter.run.ready.path, adapter.run.ready.on === 'admin' ? admin : base).toString() : null;
  const srv = { base, admin, ready, stop, exited, get log() { return readLog(); }, get alive() { return alive; } };
  if (!waitHealth) return srv;
  const until = Date.now() + 180_000;
  while (Date.now() < until) {
    if (!alive) assert.fail(`сервер ${adapter.id} вышел до готовности:\n${readLog().slice(-3000)}`);
    try {
      const r = await fetch(new URL(adapter.run.health.path, base), { signal: AbortSignal.timeout(2000) });
      if (r.status === 200) return srv;
    } catch { /* ещё не поднялся */ }
    await sleep(300);
  }
  stop();
  return assert.fail(`за 180 с ${adapter.run.health.path} не ответил 200:\n${readLog().slice(-3000)}`);
}

// ---- HTTP с cookie ------------------------------------------------------------------

/** Клиент: cookie между запросами, без перехода по редиректам; last — последняя HTML-страница. */
export function client() {
  const jar = new Map();
  const state = { last: '' };
  return {
    state,
    async request(url, { method = 'GET', headers = {}, form = null } = {}) {
      const h = { ...headers };
      if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      let body;
      if (form) {
        h['content-type'] = 'application/x-www-form-urlencoded';
        body = new URLSearchParams(form).toString();
      }
      const res = await fetch(url, { method, headers: h, body, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
      for (const sc of res.headers.getSetCookie?.() ?? []) {
        const [pair, ...attrs] = sc.split(';');
        const at = pair.indexOf('=');
        const name = pair.slice(0, at).trim();
        const value = pair.slice(at + 1).trim();
        const expired = attrs.some((a) => /max-age\s*=\s*(0|-\d+)/i.test(a) || /expires=.*1970/i.test(a));
        if (!value || expired) jar.delete(name);
        else jar.set(name, value);
      }
      const text = await res.text();
      if (/text\/html/i.test(res.headers.get('content-type') ?? '')) state.last = text;
      return { status: res.status, headers: res.headers, text };
    },
  };
}

/** Значение скрытого поля формы name из страницы. */
export function hiddenField(html, name) {
  const re = new RegExp(`<input[^>]*name=["']${name.replace(/[^\w]/g, '\\$&')}["'][^>]*>`, 'i');
  const tag = re.exec(html)?.[0] ?? '';
  return /value=["']([^"']*)["']/i.exec(tag)?.[1] ?? null;
}

/** Тело без меняющихся значений: токены полей, request id, nonce — для сравнения «одинаковый ответ». */
export const normalizeBody = (s) => String(s)
  .replace(/\b(value|content|nonce)=["'][^"']*["']/gi, '$1=""')
  .replace(/\b[0-9a-f]{16,}\b/gi, 'ID');

export { REQUIRED_STACKS };

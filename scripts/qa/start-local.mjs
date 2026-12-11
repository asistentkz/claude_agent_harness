#!/usr/bin/env node
// Поднимает продукт локально без человека (docs/arch/qa.md §2.4): .env → deps → миграции → run.serve(addr) в фоне →
// ждём run.health (до 60 с), при postgres — run.ready (на служебном или публичном порту). Останавливает только своё.
// База — QA_DATABASE_URL (отдельная база <id>_qa от init-env), если она задана; иначе DATABASE_URL из .env.
// Порты и APP_ENV, NO_DATABASE, DATABASE_URL уходят окружением или аргументами serve: они сильнее .env.
// План запуска — чистая функция launchPlan: что и с каким окружением запускать, какие адреса ждать.
//   node qa/start-local.mjs            поднять, напечатать хост
//   node qa/start-local.mjs --stop     остановить
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { isMain } from '../lib/cli.mjs';
import { SCRIPTS_DIR, findProjectRoot, loadManifest } from '../lib/project.mjs';
import { findFreePort } from '../dev/port.mjs';
import { toolDirs as findToolDirs, withPath } from '../lib/tools.mjs';

const PACK = '.harness-pack';
const pidFile = (root) => join(root, PACK, 'start-local.pid');
const logFile = (root) => join(root, PACK, 'start-local.log');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function zhdat(url, sekund) {
  const until = Date.now() + sekund * 1000;
  while (Date.now() < until) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (r.status === 200) return true;
    } catch { /* ещё не поднялся */ }
    await sleep(500);
  }
  return false;
}

/** Значение переменной: окружение процесса, иначе .env проекта. Значение никуда не печатается. */
export function envValue(root, name) {
  if (process.env[name]) return process.env[name];
  const file = join(root, '.env');
  if (!existsSync(file)) return '';
  for (const raw of readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    if (at === -1 || line.slice(0, at).trim() !== name) continue;
    const v = line.slice(at + 1).trim();
    return v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.at(-1) === v[0] ? v.slice(1, -1) : v;
  }
  return '';
}

/** Окружение QA-запуска: база QA вместо рабочей, если init-env её создал. */
export function qaDbEnv(root) {
  const url = envValue(root, 'QA_DATABASE_URL');
  return url ? { DATABASE_URL: url } : {};
}

function zhiv(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Останавливает процесс из pid-файла (вместе с дочерними: go run запускает отдельный бинарь). */
export function stopLocal(root) {
  const f = pidFile(root);
  if (!existsSync(f)) return false;
  const { pid } = JSON.parse(readFileSync(f, 'utf8'));
  if (pid && zhiv(pid)) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        try { process.kill(pid, 'SIGTERM'); } catch { /* уже нет */ }
      }
    }
  }
  rmSync(f, { force: true });
  return true;
}

/**
 * launchPlan({ backend, postgres, dbEnv, port, adminPort, toolDirs }) → { deps, migrate, serve, host, internal, healthUrl, readyUrl }.
 * Команды — с полным добавочным окружением (PATH рантайма, APP_ENV=dev, база или NO_DATABASE).
 */
export function launchPlan({ backend, postgres, dbEnv = {}, port, adminPort = null, toolDirs = [] }) {
  const run = backend.run;
  const pathEnv = withPath(toolDirs);
  const host = `http://127.0.0.1:${port}`;
  const internal = run.adminPort && adminPort ? `http://127.0.0.1:${adminPort}` : null;
  const withEnv = (c, extra) => ({ ...c, env: { ...pathEnv, ...(c.env ?? {}), ...extra } });
  const db = postgres ? dbEnv : { NO_DATABASE: '1' };
  const deps = (backend.steps?.deps ?? []).map((c) => withEnv(c, {}));
  const migrate = postgres && run.migrate?.up ? withEnv(run.migrate.up, { APP_ENV: 'dev', ...dbEnv }) : null;
  const serve = withEnv(run.serve({ host: '127.0.0.1', port, adminPort: internal ? adminPort : null }), { APP_ENV: 'dev', ...db });
  const ready = postgres && run.ready ? run.ready : null;
  const readyBase = ready?.on === 'admin' ? internal : host;
  return {
    deps,
    migrate,
    serve,
    host,
    internal,
    healthUrl: new URL(run.health.path, host).toString(),
    readyUrl: ready && readyBase ? new URL(ready.path, readyBase).toString() : null,
  };
}

const show = (c) => [c.cmd, ...(c.args ?? [])].join(' ');

/** { host, pid, stop() } либо исключение с понятной причиной. */
export async function startLocal({ root, manifest, log = console.log }) {
  const { adaptersFor } = await import('../stacks/index.mjs');
  const backend = (await adaptersFor(manifest)).find((a) => a.run);
  if (!backend) throw new Error('у стека нет команды запуска (run.serve)');
  const cwd = join(root, ...backend.root.split('/'));

  const f = pidFile(root);
  if (existsSync(f)) {
    const was = JSON.parse(readFileSync(f, 'utf8'));
    if (was.pid && zhiv(was.pid) && await zhdat(new URL(backend.run.health.path, was.host).toString(), 2)) {
      log(`  продукт уже запущен: ${was.host}`);
      return { ...was, stop: () => stopLocal(root) };
    }
    rmSync(f, { force: true });
  }

  if (!existsSync(join(root, '.env'))) {
    const initEnv = join(SCRIPTS_DIR, 'init-env.mjs');
    if (!existsSync(initEnv)) throw new Error('нет .env, а init-env.mjs не найден — запусти sync-to-project');
    log('  .env нет — создаю: init-env');
    const r = spawnSync(process.execPath, [initEnv], { cwd: root, stdio: 'inherit' });
    if (r.status !== 0) throw new Error('init-env не прошёл — смотри вывод выше');
  }

  const postgres = manifest?.storage?.type === 'postgres';
  const dbEnv = postgres ? qaDbEnv(root) : {};
  const port = await findFreePort(backend.run.port ?? 8080);
  const adminPort = backend.run.adminPort ? await findFreePort(backend.run.adminPort === port ? port + 1 : backend.run.adminPort) : null;
  const plan = launchPlan({ backend, postgres, dbEnv, port, adminPort, toolDirs: findToolDirs([backend]) });
  if (port !== backend.run.port) log(`  порт ${backend.run.port} занят — беру ${port}`);

  for (const c of plan.deps) {
    log(`  зависимости: ${show(c)}`);
    const r = spawnSync(c.cmd, c.args ?? [], { cwd, env: { ...process.env, ...c.env }, encoding: 'utf8', timeout: 10 * 60_000 });
    if (r.status !== 0) throw new Error(`${show(c)} не прошёл (код ${r.status}): ${String(r.stderr ?? r.error?.message ?? '').trim().split('\n').slice(-3).join(' | ')}`);
  }
  if (plan.migrate) {
    const c = plan.migrate;
    log(`  миграции: migrate up (${dbEnv.DATABASE_URL ? 'база QA' : 'база из .env: QA_DATABASE_URL нет'})`);
    const r = spawnSync(c.cmd, c.args ?? [], { cwd, env: { ...process.env, ...c.env }, encoding: 'utf8', timeout: 5 * 60_000 });
    if (r.status !== 0) throw new Error(`migrate up не прошёл (код ${r.status}): ${String(r.stderr ?? '').trim().split('\n').slice(-3).join(' | ')}`);
  }

  mkdirSync(join(root, PACK), { recursive: true });
  const out = openSync(logFile(root), 'a');
  const c = plan.serve;
  const child = spawn(c.cmd, c.args ?? [], {
    cwd,
    env: { ...process.env, ...c.env },
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  closeSync(out);
  child.unref();
  if (!child.pid) throw new Error(`не удалось запустить ${c.cmd} — нет инструмента? Осмотр: node .harness/scripts/doctor.mjs`);
  const { host, internal } = plan;
  writeFileSync(f, `${JSON.stringify({ pid: child.pid, host, internal, started: new Date().toISOString() })}\n`);

  if (!(await zhdat(plan.healthUrl, 60))) {
    stopLocal(root);
    throw new Error(`за 60 с ${backend.run.health.path} не ответил 200 — журнал: ${PACK}/start-local.log`);
  }
  if (plan.readyUrl && !(await zhdat(plan.readyUrl, 30))) {
    stopLocal(root);
    throw new Error(`${plan.readyUrl} не ответил 200 — база недоступна? Журнал: ${PACK}/start-local.log`);
  }
  log(`  продукт поднят: ${host}`);
  return { host, pid: child.pid, internal, stop: () => stopLocal(root) };
}

if (isMain(import.meta.url)) {
  const root = findProjectRoot();
  if (!root) {
    console.error('Не нашёл project.yaml со строкой «harness: agent-harness» — запусти из папки проекта.');
    process.exit(1);
  }
  if (process.argv.includes('--stop')) {
    console.log(stopLocal(root) ? 'Остановлено.' : 'Запущенного через start-local нет.');
    process.exit(0);
  }
  try {
    const r = await startLocal({ root, manifest: await loadManifest(root) });
    console.log(r.host);
  } catch (e) {
    console.error(`Не поднялся: ${e.message}`);
    process.exit(1);
  }
}

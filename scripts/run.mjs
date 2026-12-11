#!/usr/bin/env node
// Запуск проекта без make: команды стека из адаптера.
//   node .harness/scripts/run.mjs dev | deps | migrate-up | migrate-down | migrate-status | test [--e2e [--host URL]]
//                                 | fmt | admin-first --login <логин> | check | status | qa
//   deps — зависимости стека (steps.deps); перед dev, migrate-*, test, fmt и admin-first они ставятся сами.
//   test --e2e без --host поднимает продукт сам (qa/start-local); с --host — гоняет сквозные тесты (steps.e2e) против
//   этого адреса (7.5), адрес приходит в E2E_BASE_URL. Боевой хост (hosts.prod) — отказ: сквозные тесты пишут данные;
//   на боевом — только read-only смоук (process/09-server.md §5).
//   test при postgres и известном TEST_DATABASE_URL — сначала миграции на тестовую базу (как шаг testdb в ah-check).
// PATH команд начинается с папок рантайма, найденных doctor: тот же go/uv/php, что видит doctor.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ensureDeps } from './lib/deps.mjs';
import { opt } from './lib/cli.mjs';
import { SCRIPTS_DIR, findProjectRoot, loadManifest } from './lib/project.mjs';
import { toolDirs, withPath } from './lib/tools.mjs';

const USAGE = 'Использование: node .harness/scripts/run.mjs dev | deps | migrate-up | migrate-down | migrate-status | test [--e2e [--host URL]] | fmt | admin-first --login <логин> | check | status | qa';
const [cmd, ...rest] = process.argv.slice(2);
const root = findProjectRoot();
if (!root) {
  console.error('Не нашёл project.yaml со строкой «harness: agent-harness» — запусти из папки проекта.');
  process.exit(1);
}

const node = (script, args = []) => {
  const r = spawnSync(process.execPath, [join(SCRIPTS_DIR, ...script.split('/')), ...args], { cwd: root, stdio: 'inherit' });
  process.exit(r.status ?? 1);
};

if (cmd === 'check') node('ah-check.mjs', rest);
if (cmd === 'status') node('status-print.mjs', rest);
if (cmd === 'qa') node('qa-run.mjs', rest);

await ensureDeps(['yaml']);
const manifest = await loadManifest(root);
const { adaptersFor } = await import('./stacks/index.mjs');
const backend = (await adaptersFor(manifest)).find((a) => a.run);
if (!backend) {
  console.error('У стека нет команд запуска (run в адаптере).');
  process.exit(1);
}
const cwd = join(root, ...backend.root.split('/'));
const pathEnv = withPath(toolDirs([backend]));
const show = (c) => [c.cmd, ...(c.args ?? [])].join(' ');
const envOf = (c, extra = {}) => ({ ...process.env, ...pathEnv, ...(c.env ?? {}), ...extra });
const missingTool = (c) => `${c.cmd} не установлен — node .harness/scripts/doctor.mjs`;

function ensureEnv() {
  if (existsSync(join(root, '.env'))) return;
  console.log('.env нет — создаю: init-env');
  const r = spawnSync(process.execPath, [join(SCRIPTS_DIR, 'init-env.mjs')], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

/** Синхронный шаг с выводом в терминал; код ≠ 0 — выход с ним. */
function must(c, extra = {}, what = show(c)) {
  const r = spawnSync(c.cmd, c.args ?? [], { cwd, stdio: 'inherit', env: envOf(c, extra) });
  if (r.error?.code === 'ENOENT') {
    console.error(missingTool(c));
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`${what} не прошёл (код ${r.status ?? '—'})`);
    process.exit(r.status || 1);
  }
}

/** Зависимости стека (steps.deps) — перед dev, migrate-*, test, fmt и admin-first. */
function deps() {
  for (const c of backend.steps?.deps ?? []) must(c, {}, `зависимости: ${show(c)}`);
}

/** Последний шаг: процесс живёт, код выхода — его. */
function exec(c, extra = {}) {
  const child = spawn(c.cmd, c.args ?? [], { cwd, stdio: 'inherit', env: envOf(c, extra) });
  child.on('error', (e) => {
    console.error(e.code === 'ENOENT' ? missingTool(c) : e.message);
    process.exit(1);
  });
  child.on('close', (code) => process.exit(code ?? 1));
}

const migrate = backend.run.migrate;
const postgres = manifest.storage?.type === 'postgres';
switch (cmd) {
  case 'dev':
    ensureEnv();
    deps();
    exec(backend.run.dev);
    break;
  case 'deps':
    if (!backend.steps?.deps?.length) {
      console.log('У стека нет отдельного шага зависимостей — они подтягиваются при сборке.');
      process.exit(0);
    }
    deps();
    console.log('Зависимости на месте.');
    process.exit(0);
    break;
  case 'migrate-up':
  case 'migrate-down':
  case 'migrate-status':
    if (!migrate || !postgres) {
      console.log('Миграций нет: storage.type не postgres.');
      process.exit(0);
    }
    ensureEnv();
    deps();
    exec(migrate[cmd.slice('migrate-'.length)]);
    break;
  case 'fmt':
    if (!backend.run.fmt) {
      console.error('У стека нет команды форматирования.');
      process.exit(1);
    }
    deps();
    exec(backend.run.fmt);
    break;
  case 'admin-first': {
    const login = opt(rest, '--login');
    if (!login || login.startsWith('--')) {
      console.error('admin-first: нужен логин — node .harness/scripts/run.mjs admin-first --login <логин>');
      process.exit(1);
    }
    if (!backend.run.adminFirst) {
      console.error('У стека нет команды первого администратора (run.adminFirst).');
      process.exit(1);
    }
    if (!postgres) {
      console.error('Первый администратор живёт в базе: storage.type не postgres.');
      process.exit(1);
    }
    ensureEnv();
    deps();
    exec(backend.run.adminFirst(login));
    break;
  }
  case 'test': {
    if (!rest.includes('--e2e')) {
      deps();
      const { envValue } = await import('./qa/start-local.mjs');
      const url = postgres && migrate?.up ? envValue(root, 'TEST_DATABASE_URL') : '';
      if (url) {
        const { testDbEnv } = await import('./check/steps.mjs');
        must(migrate.up, testDbEnv(url), 'миграции тестовой базы');
      }
      exec(backend.steps.test, url ? { TEST_DATABASE_URL: url } : {});
      break;
    }
    const e2e = backend.steps?.e2e;
    if (!e2e) {
      console.error(`У стека ${backend.id} нет сквозных тестов (steps.e2e в адаптере).`);
      process.exit(1);
    }
    const hostAt = rest.indexOf('--host');
    let started;
    if (hostAt !== -1) {
      const host = rest[hostAt + 1] ?? '';
      if (!/^https?:\/\/[^\s/]+/i.test(host)) {
        console.error('--host: нужен адрес вида https://test.example.org');
        process.exit(1);
      }
      const { hostnameOf } = await import('./qa/context.mjs');
      if (manifest.hosts?.prod && hostnameOf(host) === hostnameOf(manifest.hosts.prod)) {
        console.error(`Это боевой адрес (hosts.prod: ${manifest.hosts.prod}). Сквозные тесты пишут данные — против боевого хоста они не гоняются.`);
        console.error('На боевом — только смоук без записи: /healthz, /readyz, версия сборки (process/09-server.md §5). Сквозные — на hosts.test.');
        process.exit(1);
      }
      deps();
      started = { host: host.replace(/\/+$/, ''), stop: () => {} };
      console.log(`сквозные тесты против ${started.host}`);
    } else {
      const { startLocal } = await import('./qa/start-local.mjs');
      try {
        started = await startLocal({ root, manifest });
      } catch (e) {
        console.error(`Сервис не поднялся: ${e.message}`);
        process.exit(1);
      }
    }
    const r = spawnSync(e2e.cmd, e2e.args ?? [], { cwd, stdio: 'inherit', env: envOf(e2e, { E2E_BASE_URL: started.host }) });
    started.stop();
    if (r.error?.code === 'ENOENT') console.error(missingTool(e2e));
    process.exit(r.status ?? 1);
    break;
  }
  default:
    console.error(USAGE);
    process.exit(1);
}

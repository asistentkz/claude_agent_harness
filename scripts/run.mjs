#!/usr/bin/env node
// Запуск проекта без make: команды стека из адаптера.
//   node .harness/scripts/run.mjs dev | migrate-up | migrate-down | migrate-status | test [--e2e [--host URL]] | fmt | check | status | qa
//   test --e2e без --host поднимает продукт сам (qa/start-local); с --host — гоняет сквозные тесты против этого адреса (7.5).
//   Сквозные тесты Go — файлы с `//go:build e2e`: test --e2e добавляет -tags e2e. Боевой хост (hosts.prod) — отказ:
//   сквозные тесты пишут данные; на боевом — только read-only смоук (process/09-server.md §5).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ensureDeps } from './lib/deps.mjs';
import { SCRIPTS_DIR, findProjectRoot, loadManifest } from './lib/project.mjs';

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

function ensureEnv() {
  if (existsSync(join(root, '.env'))) return;
  console.log('.env нет — создаю: init-env');
  const r = spawnSync(process.execPath, [join(SCRIPTS_DIR, 'init-env.mjs')], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function exec(c, env = {}) {
  const child = spawn(c.cmd, c.args ?? [], { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
  child.on('error', (e) => {
    console.error(e.code === 'ENOENT' ? `${c.cmd} не установлен — node .harness/scripts/doctor.mjs` : e.message);
    process.exit(1);
  });
  child.on('close', (code) => process.exit(code ?? 1));
}

const migrate = backend.run.migrate;
switch (cmd) {
  case 'dev':
    ensureEnv();
    exec(backend.run.dev);
    break;
  case 'migrate-up':
  case 'migrate-down':
  case 'migrate-status':
    if (!migrate || manifest.storage?.type !== 'postgres') {
      console.log('Миграций нет: storage.type не postgres.');
      process.exit(0);
    }
    ensureEnv();
    exec(migrate[cmd.slice('migrate-'.length)]);
    break;
  case 'fmt':
    if (!backend.run.fmt) {
      console.error('У стека нет команды форматирования.');
      process.exit(1);
    }
    exec(backend.run.fmt);
    break;
  case 'test': {
    if (!rest.includes('--e2e')) {
      exec(backend.steps.test);
      break;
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
    const r = spawnSync(backend.steps.test.cmd, ['test', '-tags', 'e2e', './e2e/...', '-count=1'], { cwd, stdio: 'inherit', env: { ...process.env, E2E_BASE_URL: started.host } });
    started.stop();
    process.exit(r.status ?? 1);
    break;
  }
  default:
    console.error('Использование: node .harness/scripts/run.mjs dev | migrate-up | migrate-down | migrate-status | test [--e2e [--host URL]] | fmt | check | status | qa');
    process.exit(1);
}

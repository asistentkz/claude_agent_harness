#!/usr/bin/env node
// Единственный писатель .env проекта (правило env-single-writer). Значения секретов не печатаются никогда.
//   node .harness/scripts/init-env.mjs [--env dev|test|prod] [--check] [--no-db]
// Состав — из адаптера стека: env.defaults, envValues[среда], env.generated. Уже заданные значения не меняются.
// generated: строка — 32 случайных байта hex; объект { name, bytes, encoding: hex|base64, prefix } — например
// ключ Laravel { name: 'APP_KEY', bytes: 32, encoding: 'base64', prefix: 'base64:' }.
// DATABASE_URL при storage postgres: суперпользователь из pgpass → пользователь ОС (brew) → инструкция человеку.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isMain, opt } from './lib/cli.mjs';
import { findKnown, osKey } from './lib/tools.mjs';
import { writeAtomic } from './lib/fsx.mjs';

/** Нормальная форма записи env.generated. */
export function generatedSpec(g) {
  if (typeof g === 'string') return { name: g, bytes: 32, encoding: 'hex', prefix: '' };
  return { name: g.name, bytes: g.bytes ?? 32, encoding: g.encoding ?? 'hex', prefix: g.prefix ?? '' };
}

/** Случайное значение по записи generated; rand(n) → Buffer — подменяется в тестах. */
export function generateValue(g, rand = randomBytes) {
  const s = generatedSpec(g);
  return `${s.prefix}${rand(s.bytes).toString(s.encoding)}`;
}

const isDbName = (n) => /DATABASE_URL$/.test(n);

// ---- PostgreSQL --------------------------------------------------------------

function psqlPath() {
  if (spawnSync('psql', ['--version'], { encoding: 'utf8' }).status === 0) return 'psql';
  return findKnown({ id: 'psql' }, { os: osKey() });
}

// Значения передаются переменными окружения и читаются \getenv; в SQL они попадают только через
// psql-подстановку :'имя' (литерал) — тот же смысл, что у подготовленного запроса.
const SQL = String.raw`\set ON_ERROR_STOP on
\getenv ah_role AH_ROLE
\getenv ah_pw AH_PW
\getenv ah_dbs AH_DBS
SELECT format('CREATE ROLE %I LOGIN', :'ah_role') WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'ah_role') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'ah_role', :'ah_pw') \gexec
SELECT format('CREATE DATABASE %I OWNER %I', d, :'ah_role') FROM unnest(string_to_array(:'ah_dbs', ',')) AS d WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = d) \gexec
`;

function createDatabase(manifest) {
  const psql = psqlPath();
  if (!psql) return { ok: false, why: 'psql не найден — node .harness/scripts/doctor.mjs покажет, как поставить PostgreSQL' };
  const role = String(manifest.id).replace(/-/g, '_');
  const dbs = [role, `${role}_test`, `${role}_qa`];
  const pw = randomBytes(24).toString('hex');
  const tries = [
    { label: 'pgpass', args: ['-h', 'localhost', '-U', 'postgres', '-d', 'postgres', '-w'] },
    { label: 'пользователь ОС', args: ['-h', 'localhost', '-d', 'postgres', '-w'] },
  ];
  for (const t of tries) {
    const r = spawnSync(psql, [...t.args, '-q', '-X'], {
      input: SQL,
      encoding: 'utf8',
      env: { ...process.env, AH_ROLE: role, AH_PW: pw, AH_DBS: dbs.join(','), PGCONNECT_TIMEOUT: '5' },
      timeout: 60_000,
    });
    if (r.status === 0) {
      const url = (db) => `postgres://${role}:${pw}@localhost:5432/${db}?sslmode=disable`;
      return { ok: true, via: t.label, dev: url(dbs[0]), test: url(dbs[1]), qa: url(dbs[2]), dbs };
    }
  }
  return { ok: false, why: 'нет доступа суперпользователя PostgreSQL ни через pgpass, ни от имени пользователя ОС' };
}

async function main() {
  const argv = process.argv.slice(2);
  const ENV = opt(argv, '--env', 'dev');
  const CHECK = argv.includes('--check');
  const { ensureDeps } = await import('./lib/deps.mjs');
  const { findProjectRoot, loadManifest } = await import('./lib/project.mjs');

  const root = findProjectRoot();
  if (!root) {
    console.error('Не нашёл project.yaml со строкой «harness: agent-harness» — запусти из папки проекта.');
    process.exit(1);
  }
  if (!['dev', 'test', 'prod'].includes(ENV)) {
    console.error('--env: dev, test или prod');
    process.exit(1);
  }
  await ensureDeps(['yaml']);
  const manifest = await loadManifest(root);
  const { adaptersFor } = await import('./stacks/index.mjs');
  const backend = (await adaptersFor(manifest)).find((a) => a.env);
  if (!backend) {
    console.error('У стека нет описания переменных окружения (env в адаптере).');
    process.exit(1);
  }

  const file = join(root, '.env');
  const KEY = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const current = new Map();
  for (const l of lines) {
    const m = KEY.exec(l);
    if (m) current.set(m[1], m[2]);
  }

  const postgres = manifest.storage?.type === 'postgres';
  const wanted = { ...backend.env.defaults, ...(backend.envValues?.[ENV] ?? {}) };
  if (!postgres) wanted.NO_DATABASE = '1';
  const generated = backend.env.generated.map(generatedSpec).filter((g) => postgres || !isDbName(g.name));

  if (CHECK) {
    const names = [...Object.keys(wanted), ...generated.map((g) => g.name), ...(postgres ? ['TEST_DATABASE_URL'] : [])];
    for (const n of [...new Set(names)]) console.log(`  ${current.has(n) ? '[ok]' : '[!!]'} ${n}`);
    process.exit(names.every((n) => current.has(n)) ? 0 : 1);
  }

  const additions = [];
  const add = (name, value) => {
    if (current.has(name)) return;
    current.set(name, value);
    additions.push(name);
  };

  for (const [k, v] of Object.entries(wanted)) add(k, v);

  let dbNote = null;
  if (postgres && !argv.includes('--no-db') && !current.has('DATABASE_URL')) {
    const r = createDatabase(manifest);
    if (r.ok) {
      add('DATABASE_URL', ENV === 'test' ? r.test : r.dev);
      add('TEST_DATABASE_URL', r.test);
      add('QA_DATABASE_URL', r.qa);
      dbNote = `база: ${r.dbs.join(', ')} (доступ: ${r.via})`;
    } else {
      dbNote = `DATABASE_URL не создан: ${r.why}.\n`
        + '  Что сделать человеку (пароль в чат не вводить): установить PostgreSQL командой из doctor —\n'
        + '  на Windows node .harness/scripts/setup/pg-install.mjs сам кладёт пароль в pgpass — и запустить init-env ещё раз.';
    }
  }

  for (const g of generated) if (!isDbName(g.name)) add(g.name, generateValue(g));

  if (!additions.length) {
    console.log('.env: без изменений');
    if (dbNote) console.log(`  ${dbNote}`);
    process.exit(dbNote && !current.has('DATABASE_URL') && postgres ? 1 : 0);
  }

  const out = [...lines.filter((l, i) => !(i === lines.length - 1 && l === ''))];
  if (!out.length) out.push('# Пишет только node .harness/scripts/init-env.mjs. В git не попадает. Агенту чтение запрещено.');
  for (const n of additions) out.push(`${n}=${current.get(n)}`);
  writeAtomic(file, `${out.join('\n')}\n`);
  if (process.platform !== 'win32') chmodSync(file, 0o600);

  console.log(`.env: добавлено ${additions.length} — ${additions.join(', ')} (значения не показываются)`);
  if (dbNote) console.log(`  ${dbNote}`);
  process.exit(postgres && !current.has('DATABASE_URL') ? 1 : 0);
}

if (isMain(import.meta.url)) await main();

// qa/start-local: база QA (QA_DATABASE_URL от init-env) для миграций и запуска; окружение сильнее .env.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importRepo, makeProject, writeFiles } from '../helpers.mjs';

const { envValue, qaDbEnv } = await importRepo('scripts/qa/start-local.mjs');

test('qaDbEnv: QA_DATABASE_URL из .env становится DATABASE_URL запуска', (t) => {
  const dir = makeProject(t);
  writeFiles(dir, { '.env': '# init-env\nDATABASE_URL=postgres://dev\nexport QA_DATABASE_URL="postgres://qa"\n' });
  const saved = process.env.QA_DATABASE_URL;
  delete process.env.QA_DATABASE_URL;
  t.after(() => { if (saved !== undefined) process.env.QA_DATABASE_URL = saved; });
  assert.deepEqual(qaDbEnv(dir), { DATABASE_URL: 'postgres://qa' });
});

test('qaDbEnv: нет QA_DATABASE_URL — окружение не меняется (база из .env)', (t) => {
  const dir = makeProject(t);
  writeFiles(dir, { '.env': 'DATABASE_URL=postgres://dev\n' });
  const saved = process.env.QA_DATABASE_URL;
  delete process.env.QA_DATABASE_URL;
  t.after(() => { if (saved !== undefined) process.env.QA_DATABASE_URL = saved; });
  assert.deepEqual(qaDbEnv(dir), {});
});

test('envValue: переменная окружения процесса сильнее .env', (t) => {
  const dir = makeProject(t);
  writeFiles(dir, { '.env': 'QA_DATABASE_URL=postgres://file\n' });
  const saved = process.env.QA_DATABASE_URL;
  process.env.QA_DATABASE_URL = 'postgres://process';
  t.after(() => { if (saved === undefined) delete process.env.QA_DATABASE_URL; else process.env.QA_DATABASE_URL = saved; });
  assert.equal(envValue(dir, 'QA_DATABASE_URL'), 'postgres://process');
});

// ---- план запуска: чистая функция (run.serve, adminPort, ready, deps перед миграциями) ----------------

const { launchPlan } = await importRepo('scripts/qa/start-local.mjs');
const go = (await importRepo('scripts/stacks/go.mjs')).default;
const QA = { DATABASE_URL: 'postgres://qa' };

test('план go с postgres: deps нет, migrate up на базе QA, serve с портами, health на публичном, ready на служебном', () => {
  const p = launchPlan({ backend: go, postgres: true, dbEnv: QA, port: 8181, adminPort: 9191, toolDirs: [] });
  assert.deepEqual(p.deps, []);
  assert.deepEqual(p.migrate.args, ['run', './cmd/server', 'migrate', 'up']);
  assert.equal(p.migrate.env.APP_ENV, 'dev');
  assert.equal(p.migrate.env.DATABASE_URL, 'postgres://qa');
  assert.equal(p.serve.env.LISTEN_ADDR, '127.0.0.1:8181');
  assert.equal(p.serve.env.INTERNAL_ADDR, '127.0.0.1:9191');
  assert.equal(p.serve.env.DATABASE_URL, 'postgres://qa');
  assert.equal(p.host, 'http://127.0.0.1:8181');
  assert.equal(p.healthUrl, 'http://127.0.0.1:8181/healthz');
  assert.equal(p.readyUrl, 'http://127.0.0.1:9191/readyz');
});

test('план без базы: NO_DATABASE=1, без миграций и без ready', () => {
  const p = launchPlan({ backend: go, postgres: false, dbEnv: {}, port: 8080, adminPort: 9090, toolDirs: [] });
  assert.equal(p.migrate, null);
  assert.equal(p.serve.env.NO_DATABASE, '1');
  assert.equal(p.serve.env.APP_ENV, 'dev');
  assert.equal(p.readyUrl, null);
});

/** Адаптер в духе PHP: ready на публичном, без служебного порта, deps перед миграциями, serve через -S. */
const phpLike = {
  id: 'php', root: 'backend',
  steps: { deps: [{ cmd: 'node', args: ['setup.mjs', '--composer'] }, { cmd: 'php', args: ['.tools/composer.phar', 'install'] }] },
  run: {
    migrate: { up: { cmd: 'php', args: ['artisan', 'migrate', '--force'] } },
    serve: ({ host, port }) => ({ cmd: 'php', args: ['-S', `${host}:${port}`, '-t', 'public', 'server.php'] }),
    health: { path: '/healthz' }, ready: { path: '/internal/readyz', on: 'public' }, port: 8080,
  },
};

test('план PHP-подобного адаптера: deps по порядку, ready на публичном, служебного порта нет', () => {
  const p = launchPlan({ backend: phpLike, postgres: true, dbEnv: QA, port: 8282, adminPort: null, toolDirs: [] });
  assert.deepEqual(p.deps.map((c) => c.args[0]), ['setup.mjs', '.tools/composer.phar']);
  assert.deepEqual(p.serve.args, ['-S', '127.0.0.1:8282', '-t', 'public', 'server.php']);
  assert.equal(p.readyUrl, 'http://127.0.0.1:8282/internal/readyz');
  assert.equal(p.internal, null);
});

test('план: папки рантайма от doctor — в PATH всех команд', () => {
  const p = launchPlan({ backend: phpLike, postgres: true, dbEnv: QA, port: 8282, adminPort: null, toolDirs: ['/opt/php/bin'] });
  for (const c of [...p.deps, p.migrate, p.serve]) {
    const key = Object.keys(c.env).find((k) => k.toLowerCase() === 'path');
    assert.ok(key && c.env[key].startsWith('/opt/php/bin'), JSON.stringify(c.env));
  }
});

for (const id of ['python', 'php']) {
  test(`план для поставляемого адаптера ${id} (если он есть) строится без ошибок`, async (t) => {
    let a;
    try {
      a = (await importRepo(`scripts/stacks/${id}.mjs`)).default;
    } catch {
      t.skip(`не проверено: адаптер ${id} ещё не поставлен`);
      return;
    }
    const p = launchPlan({ backend: a, postgres: true, dbEnv: QA, port: 8383, adminPort: a.run.adminPort ? 9393 : null, toolDirs: [] });
    assert.match(JSON.stringify(p.serve), /8383/);
    assert.ok(p.healthUrl.startsWith('http://127.0.0.1:8383'));
  });
}

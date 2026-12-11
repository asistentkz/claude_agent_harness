// scripts/check/steps.mjs: прогонщик шагов адаптера с подставным exec.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fakeExec, importRepo, makeProject } from '../helpers.mjs';

const NOW = new Date('2026-12-10T12:00:00Z');

async function steps() {
  return importRepo('scripts/check/steps.mjs');
}

async function goAdapter() {
  return (await importRepo('scripts/stacks/go.mjs')).default;
}

const byName = (results, name) => results.filter((r) => r.name === name);
const statusOf = (results, name) => {
  const list = byName(results, name);
  assert.ok(list.length > 0, `нет шага ${name} в результатах: ${results.map((r) => r.name)}`);
  if (list.some((r) => r.status === 'red')) return 'red';
  if (list.some((r) => r.status === 'warn')) return 'warn';
  return list[0].status;
};

/** Всё зелёное, govulncheck без находок. */
const allGreen = () => ({ code: 0, stdout: '', stderr: '' });
const auditClean = JSON.stringify({ config: { scanner_name: 'govulncheck' } });

function goExec(overrides = {}) {
  return fakeExec((cmd, args) => {
    const key = `${cmd} ${args[0] ?? ''}`.trim();
    if (overrides[key]) return overrides[key](cmd, args);
    if (cmd === 'go' && args.includes('govulncheck')) return { code: 0, stdout: auditClean };
    return allGreen();
  });
}

test('все шаги go зелёные — результаты в порядке format → lint → types → test → build → audit', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const res = await runSteps([await goAdapter()], { root, exec: goExec(), now: NOW });
  const order = [...new Set(res.map((r) => r.name))];
  assert.deepEqual(order, ['go:format', 'go:lint', 'go:types', 'go:test', 'go:build', 'go:audit']);
  assert.ok(res.every((r) => r.status === 'ok'), JSON.stringify(res));
});

test('команды выполняются из каталога адаптера (backend/)', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const exec = goExec();
  await runSteps([await goAdapter()], { root, exec, now: NOW });
  assert.ok(exec.calls.length > 0);
  for (const c of exec.calls) assert.match(String(c.opts.cwd), /backend$/);
});

test('нет инструмента (ENOENT) — красный с именем шага, прогон не обрывается', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const exec = goExec({ 'go tool': () => 'ENOENT' });
  const res = await runSteps([await goAdapter()], { root, exec, now: NOW });
  assert.equal(statusOf(res, 'go:lint'), 'red');
  const red = byName(res, 'go:lint').find((r) => r.status === 'red');
  assert.match(red.message, /не установлен|нет инструмента/i);
  assert.equal(statusOf(res, 'go:test'), 'ok', 'следующие шаги должны выполниться');
});

test('нет go совсем — каждый шаг go красный, ни одного «пропущено»', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const exec = fakeExec(() => 'ENOENT');
  const res = await runSteps([await goAdapter()], { root, exec, now: NOW });
  for (const name of ['go:format', 'go:lint', 'go:types', 'go:test', 'go:build', 'go:audit']) {
    assert.equal(statusOf(res, name), 'red', name);
  }
  assert.ok(!res.some((r) => r.status === 'skip'));
});

test('format с failIfOutput: gofmt напечатал файл — красный go:format', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const exec = goExec({ 'gofmt -l': () => ({ code: 0, stdout: 'main.go\n' }) });
  const res = await runSteps([await goAdapter()], { root, exec, now: NOW });
  assert.equal(statusOf(res, 'go:format'), 'red');
});

test('падающий тест — красный go:test', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const exec = goExec({ 'go test': () => ({ code: 1, stdout: '--- FAIL: TestX\nFAIL\n' }) });
  const res = await runSteps([await goAdapter()], { root, exec, now: NOW });
  assert.equal(statusOf(res, 'go:test'), 'red');
});

test('ci: true — запускается steps.test.ci (с -race)', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const exec = goExec();
  await runSteps([await goAdapter()], { root, exec, ci: true, now: NOW });
  const testCalls = exec.calls.filter((c) => c.cmd === 'go' && c.args[0] === 'test');
  assert.ok(testCalls.length > 0);
  assert.ok(testCalls.every((c) => c.args.includes('-race')));
});

test('аудит без сети — жёлтый «не проверено», с delivery — красный', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const offline = { 'go tool': (cmd, args) => (args.includes('govulncheck')
    ? { code: 1, stdout: '', stderr: 'govulncheck: dial tcp: lookup vuln.go.dev: no such host' }
    : allGreen()) };
  const res = await runSteps([await goAdapter()], { root, exec: goExec(offline), now: NOW });
  assert.equal(statusOf(res, 'go:audit'), 'warn');
  assert.match(byName(res, 'go:audit')[0].message, /не проверено/);
  const del = await runSteps([await goAdapter()], { root, exec: goExec(offline), delivery: true, now: NOW });
  assert.equal(statusOf(del, 'go:audit'), 'red');
});

test('адаптер без steps (фасет templates) — результатов нет', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const go = await goAdapter();
  const tpl = (await importRepo('scripts/stacks/templates.mjs')).default(go.facets.templates, go);
  assert.equal(tpl.id, 'templates');
  const res = await runSteps([tpl], { root, exec: goExec(), now: NOW });
  assert.deepEqual(res, []);
});

// ---- deps, обрыв после красного deps, testdb, PATH ------------------------------

/** Адаптер-заглушка со всеми шагами и миграциями: команды стека — «st». */
function stackAdapter(extra = {}) {
  const c = (name) => ({ cmd: 'st', args: [name] });
  return {
    id: 'st', kind: 'backend', root: 'backend',
    detect: [], code: { ext: ['.x'], skip: [] },
    tests: { isTest: () => false, candidates: () => [], data: [] },
    lock: [], notCounted: [], permissions: [], gitignore: [],
    doctor: [{ id: 'st', cmd: ['st', '--version'], install: { windows: ['x'], mac: ['x'], linux: ['x'] } }],
    steps: {
      deps: [c('deps-a'), c('deps-b')],
      format: c('format'), lint: [c('lint')], types: c('types'), test: c('test'), build: c('build'),
      audit: { ...c('audit'), network: true, parse: () => ({ network: true, findings: [] }) },
    },
    run: { dev: c('dev'), migrate: { up: c('migrate-up'), down: c('migrate-down'), status: c('migrate-status') }, health: { path: '/healthz' }, port: 8080 },
    ...extra,
  };
}

const DB_URL = 'postgres://app:Sekret-Parol-9@localhost:5432/app_test?sslmode=disable';

test('ORDER: deps, format, lint, types, test, build, audit', async () => {
  const { ORDER } = await steps();
  assert.deepEqual(ORDER, ['deps', 'format', 'lint', 'types', 'test', 'build', 'audit']);
});

test('deps идут первыми, все команды deps по порядку', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const exec = fakeExec(() => ({ code: 0 }));
  const res = await runSteps([stackAdapter()], { root, exec, now: NOW, toolDirs: [] });
  assert.deepEqual([...new Set(res.map((r) => r.name))], ['st:deps', 'st:format', 'st:lint', 'st:types', 'st:test', 'st:build', 'st:audit']);
  assert.deepEqual(exec.calls.slice(0, 2).map((c) => c.args[0]), ['deps-a', 'deps-b']);
});

test('красный deps — остальные шаги адаптера красные «не запускался», команды не зовутся', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const exec = fakeExec((cmd, args) => (args[0] === 'deps-a' ? { code: 1, stderr: 'resolution failed' } : { code: 0 }));
  const res = await runSteps([stackAdapter()], { root, exec, now: NOW, toolDirs: [] });
  assert.equal(statusOf(res, 'st:deps'), 'red');
  for (const name of ['st:format', 'st:lint', 'st:types', 'st:test', 'st:build', 'st:audit']) {
    assert.equal(statusOf(res, name), 'red', name);
    assert.match(byName(res, name)[0].message, /не запускался/);
  }
  assert.ok(!res.some((r) => r.status === 'skip'), 'не skip — красный');
  assert.deepEqual(exec.calls.map((c) => c.args[0]), ['deps-a'], 'после красного deps ничего не запускается, и deps-b тоже');
});

test('нет инструмента на deps — тоже обрыв: красный «нет инструмента», дальше «не запускался»', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const res = await runSteps([stackAdapter()], { root, exec: fakeExec(() => 'ENOENT'), now: NOW, toolDirs: [] });
  assert.match(byName(res, 'st:deps')[0].message, /не установлен/);
  assert.match(byName(res, 'st:test')[0].message, /не запускался/);
});

test('обрыв касается только своего адаптера: второй адаптер идёт как обычно', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const other = { ...stackAdapter(), id: 'go', steps: { test: { cmd: 'ok-tool', args: ['test'] } } };
  const exec = fakeExec((cmd, args) => (args[0] === 'deps-a' ? { code: 1 } : { code: 0 }));
  const res = await runSteps([stackAdapter(), other], { root, exec, now: NOW, toolDirs: [] });
  assert.equal(statusOf(res, 'go:test'), 'ok');
});

test('testdb: postgres и TEST_DATABASE_URL — migrate up на тестовую базу, затем test с переменной; значение не печатается', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const exec = fakeExec(() => ({ code: 0 }));
  const res = await runSteps([stackAdapter()], { root, exec, now: NOW, toolDirs: [], postgres: true, testDbUrl: DB_URL });
  const names = [...new Set(res.map((r) => r.name))];
  assert.deepEqual(names.slice(4, 6), ['st:testdb', 'st:test'], names.join(','));
  assert.equal(statusOf(res, 'st:testdb'), 'ok');
  const mig = exec.calls.find((c) => c.args[0] === 'migrate-up');
  assert.equal(mig.opts.env.DATABASE_URL, DB_URL);
  assert.equal(mig.opts.env.APP_ENV, 'test');
  const testCall = exec.calls.find((c) => c.args[0] === 'test');
  assert.equal(testCall.opts.env.TEST_DATABASE_URL, DB_URL);
  assert.ok(exec.calls.indexOf(mig) < exec.calls.indexOf(testCall));
  assert.ok(!JSON.stringify(res).includes('Sekret-Parol-9'), 'значение TEST_DATABASE_URL попало в вывод');
});

test('testdb красный — test «не запускался», а build и audit идут', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const exec = fakeExec((cmd, args) => (args[0] === 'migrate-up' ? { code: 1, stderr: `connect ${DB_URL} refused` } : { code: 0 }));
  const res = await runSteps([stackAdapter()], { root, exec, now: NOW, toolDirs: [], postgres: true, testDbUrl: DB_URL });
  assert.equal(statusOf(res, 'st:testdb'), 'red');
  assert.match(byName(res, 'st:test')[0].message, /не запускался/);
  assert.equal(statusOf(res, 'st:build'), 'ok');
  assert.ok(!exec.calls.some((c) => c.args[0] === 'test'));
});

test('testdb: postgres без TEST_DATABASE_URL — skip с причиной локально, красный в CI; storage none — шага нет', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const local = await runSteps([stackAdapter()], { root, exec: fakeExec(() => ({ code: 0 })), now: NOW, toolDirs: [], postgres: true });
  assert.equal(statusOf(local, 'st:testdb'), 'skip');
  assert.match(byName(local, 'st:testdb')[0].message, /TEST_DATABASE_URL/);
  const ci = await runSteps([stackAdapter()], { root, exec: fakeExec(() => ({ code: 0 })), now: NOW, toolDirs: [], postgres: true, ci: true });
  assert.equal(statusOf(ci, 'st:testdb'), 'red');
  const none = await runSteps([stackAdapter()], { root, exec: fakeExec(() => ({ code: 0 })), now: NOW, toolDirs: [] });
  assert.equal(byName(none, 'st:testdb').length, 0);
});

test('afterDeps (миграции --ci): сразу после deps и до format; при красном deps получает broken', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const seen = [];
  const afterDeps = async (ad, { broken }) => {
    seen.push(broken);
    return [{ name: `${ad.id}:migrate`, status: broken ? 'red' : 'ok', message: broken ? `не запускался: ${broken}` : 'up-down-up' }];
  };
  const ok = await runSteps([stackAdapter()], { root, exec: fakeExec(() => ({ code: 0 })), now: NOW, toolDirs: [], afterDeps });
  assert.deepEqual([...new Set(ok.map((r) => r.name))].slice(0, 3), ['st:deps', 'st:migrate', 'st:format']);
  const bad = await runSteps([stackAdapter()], { root, exec: fakeExec((c, a) => (a[0] === 'deps-a' ? { code: 1 } : { code: 0 })), now: NOW, toolDirs: [], afterDeps });
  assert.equal(statusOf(bad, 'st:migrate'), 'red');
  assert.match(seen[1], /зависимости не поставились/);
  const noDeps = { ...stackAdapter(), steps: { test: { cmd: 'st', args: ['test'] } } };
  const nd = await runSteps([noDeps], { root, exec: fakeExec(() => ({ code: 0 })), now: NOW, toolDirs: [], afterDeps });
  assert.deepEqual(nd.map((r) => r.name), ['st:migrate', 'st:test'], 'без deps — до первого шага');
});

test('PATH команд: папки рантайма от doctor стоят в начале PATH каждого вызова', async (t) => {
  const { runSteps } = await steps();
  const root = makeProject(t);
  const exec = fakeExec(() => ({ code: 0 }));
  const dir = path.join(root, 'runtime-bin');
  await runSteps([stackAdapter()], { root, exec, now: NOW, toolDirs: [dir] });
  for (const c of exec.calls) {
    const key = Object.keys(c.opts.env).find((k) => k.toLowerCase() === 'path');
    assert.ok(key, 'нет PATH в окружении вызова');
    assert.equal(c.opts.env[key].split(path.delimiter)[0], dir);
  }
});

// ---- исключения security-exceptions.yaml --------------------------------

const FINDING = { id: 'GO-2026-0001', package: 'example.org/lib', severity: 'HIGH' };

/** Адаптер-заглушка: аудит возвращает заданные находки. */
function fakeAuditAdapter(findings) {
  return {
    id: 'fake', kind: 'backend', root: '.',
    detect: [], code: { ext: ['.x'], skip: [] },
    tests: { isTest: () => false, candidates: () => [], data: [] },
    lock: [], notCounted: [], permissions: [], doctor: [], gitignore: [],
    steps: {
      audit: { cmd: 'fake-audit', args: [], network: true, parse: () => ({ network: true, findings }) },
    },
  };
}

function exceptions(entry) {
  const lines = ['- id: GO-2026-0001', '  package: example.org/lib'];
  if (entry.reason !== null) lines.push(`  reason: ${entry.reason ?? 'исправления нет; путь вызова не достижим'}`);
  if (entry.owner !== null) lines.push(`  owner: ${entry.owner ?? 'Иван'}`);
  lines.push(`  added: ${entry.added}`, `  expires: ${entry.expires}`);
  return `${lines.join('\n')}\n`;
}

async function auditWith(t, files, findings = [FINDING]) {
  const { runSteps } = await steps();
  const root = makeProject(t, files);
  const res = await runSteps([fakeAuditAdapter(findings)], { root, exec: fakeExec(() => ({ code: 0 })), now: NOW });
  const audit = byName(res, 'fake:audit');
  assert.equal(audit.length > 0, true, `нет шага fake:audit: ${JSON.stringify(res)}`);
  return audit;
}

test('находка без исключения — красный', async (t) => {
  const audit = await auditWith(t, {});
  assert.ok(audit.some((r) => r.status === 'red'));
});

test('находка с fixed — красный «обнови пакет до версии»', async (t) => {
  const audit = await auditWith(t, {}, [{ ...FINDING, fixed: 'v1.2.3' }]);
  const red = audit.find((r) => r.status === 'red');
  assert.ok(red);
  assert.match(red.message, /обнови/);
  assert.match(red.message, /example\.org\/lib/);
});

test('исключение в сроке (24 дня) — находка пропускается', async (t) => {
  const audit = await auditWith(t, { 'security-exceptions.yaml': exceptions({ added: '2026-12-01', expires: '2026-12-25' }) });
  assert.ok(audit.every((r) => r.status !== 'red'), JSON.stringify(audit));
});

test('исключение ровно 30 дней — допустимо', async (t) => {
  const audit = await auditWith(t, { 'security-exceptions.yaml': exceptions({ added: '2026-12-01', expires: '2026-12-31' }) });
  assert.ok(audit.every((r) => r.status !== 'red'), JSON.stringify(audit));
});

test('исключение просрочено — красный «просрочено»', async (t) => {
  const audit = await auditWith(t, { 'security-exceptions.yaml': exceptions({ added: '2026-11-01', expires: '2026-11-25' }) });
  const red = audit.find((r) => r.status === 'red');
  assert.ok(red);
  assert.match(red.message, /просроч/);
});

test('исключение длиннее 30 дней — красный', async (t) => {
  const audit = await auditWith(t, { 'security-exceptions.yaml': exceptions({ added: '2026-12-01', expires: '2027-01-15' }) });
  const red = audit.find((r) => r.status === 'red');
  assert.ok(red);
  assert.match(red.message, /30/);
});

test('исключение без reason или owner — красный', async (t) => {
  for (const missing of [{ reason: null }, { owner: null }]) {
    const audit = await auditWith(t, {
      'security-exceptions.yaml': exceptions({ added: '2026-12-01', expires: '2026-12-25', ...missing }),
    });
    assert.ok(audit.some((r) => r.status === 'red'), JSON.stringify(missing));
  }
});

// ---- миграции --ci: вверх-вниз-вверх только на тестовой базе ----------------------------------

test('migrateCycle: up, down, up с DATABASE_URL = TEST_DATABASE_URL и APP_ENV=test; значение не печатается', async (t) => {
  const { migrateCycle } = await steps();
  const root = makeProject(t);
  const exec = fakeExec(() => ({ code: 0 }));
  const res = await migrateCycle(stackAdapter(), { root, exec, pathEnv: {}, broken: null, testDbUrl: DB_URL });
  assert.deepEqual(res.map((r) => [r.name, r.status]), [['st:migrate', 'ok']]);
  assert.deepEqual(exec.calls.map((c) => c.args[0]), ['migrate-up', 'migrate-down', 'migrate-up']);
  for (const c of exec.calls) {
    assert.equal(c.opts.env.DATABASE_URL, DB_URL, 'миграции идут только на тестовую базу');
    assert.equal(c.opts.env.TEST_DATABASE_URL, DB_URL);
    assert.equal(c.opts.env.APP_ENV, 'test');
  }
});

test('migrateCycle без TEST_DATABASE_URL — красный «нет тестовой базы», команды не запускаются (рабочая база не откатывается)', async (t) => {
  const { migrateCycle } = await steps();
  const root = makeProject(t);
  const exec = fakeExec(() => ({ code: 0 }));
  const res = await migrateCycle(stackAdapter(), { root, exec, pathEnv: {}, broken: null, testDbUrl: null });
  assert.equal(res.length, 1);
  assert.equal(res[0].status, 'red');
  assert.match(res[0].message, /нет тестовой базы/);
  assert.equal(exec.calls.length, 0);
});

test('migrateCycle: красный deps — «не запускался»; упавшая миграция — красный без строки подключения в выводе', async (t) => {
  const { migrateCycle } = await steps();
  const root = makeProject(t);
  const broken = await migrateCycle(stackAdapter(), { root, exec: fakeExec(() => ({ code: 0 })), pathEnv: {}, broken: 'зависимости не поставились (st:deps)', testDbUrl: DB_URL });
  assert.match(broken[0].message, /не запускался/);
  const exec = fakeExec((c, a) => (a[0] === 'migrate-down' ? { code: 1, stderr: `connect ${DB_URL} failed` } : { code: 0 }));
  const res = await migrateCycle(stackAdapter(), { root, exec, pathEnv: {}, broken: null, testDbUrl: DB_URL });
  assert.equal(res[0].status, 'red');
  assert.match(res[0].message, /down/);
  assert.ok(!JSON.stringify(res).includes('Sekret-Parol-9'), 'значение TEST_DATABASE_URL попало в вывод');
});

// scripts/check/steps.mjs: прогонщик шагов адаптера с подставным exec.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
  const tpl = (await importRepo('scripts/stacks/templates.mjs')).default;
  const res = await runSteps([tpl], { root, exec: goExec(), now: NOW });
  assert.deepEqual(res, []);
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

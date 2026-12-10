// scripts/stacks/index.mjs: форма адаптера (stack-adapter.md §1) и выбор адаптеров по манифесту.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { importRepo } from '../helpers.mjs';

const SKETCHES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sketches');

async function stacks() {
  return importRepo('scripts/stacks/index.mjs');
}

async function adapter(id) {
  return (await importRepo(`scripts/stacks/${id}.mjs`)).default;
}

test('go.mjs проходит проверку формы: checkAdapter → []', async () => {
  const { checkAdapter } = await stacks();
  assert.deepEqual(checkAdapter(await adapter('go')), []);
});

test('templates.mjs проходит проверку формы: checkAdapter → []', async () => {
  const { checkAdapter } = await stacks();
  assert.deepEqual(checkAdapter(await adapter('templates')), []);
});

for (const id of ['python', 'php', 'vite']) {
  test(`набросок ${id} из tests/unit/sketches проходит форму (вместимость контракта)`, async () => {
    const { checkAdapter } = await stacks();
    const sketch = (await import(pathToFileURL(path.join(SKETCHES, `${id}.mjs`)).href)).default;
    assert.deepEqual(checkAdapter(sketch), []);
  });
}

test('сломанный адаптер: нет id, неверный kind, tests.isTest не функция — список проблем', async () => {
  const { checkAdapter } = await stacks();
  const go = await adapter('go');
  const broken = { ...go, id: undefined, kind: 'mobile', tests: { ...go.tests, isTest: 'нет' } };
  const problems = checkAdapter(broken);
  assert.ok(Array.isArray(problems));
  assert.ok(problems.length >= 3, `ждали ≥3 проблем: ${JSON.stringify(problems)}`);
});

test('адаптер без обязательных permissions / doctor / gitignore — проблемы названы по полю', async () => {
  const { checkAdapter } = await stacks();
  const go = await adapter('go');
  const { permissions, doctor, gitignore, ...rest } = go;
  const problems = checkAdapter(rest).join('\n');
  assert.match(problems, /permissions/);
  assert.match(problems, /doctor/);
  assert.match(problems, /gitignore/);
});

test('audit без network: true или без parse — проблема', async () => {
  const { checkAdapter } = await stacks();
  const go = await adapter('go');
  const bad = { ...go, steps: { ...go.steps, audit: { cmd: 'go', args: ['x'] } } };
  assert.ok(checkAdapter(bad).length > 0);
});

test('adaptersFor: go + none → [go]; go + templates → [go, templates]', async () => {
  const { adaptersFor } = await stacks();
  const one = await adaptersFor({ backend: { language: 'go' }, frontend: { kind: 'none' } });
  assert.deepEqual(one.map((a) => a.id), ['go']);
  const two = await adaptersFor({ backend: { language: 'go' }, frontend: { kind: 'templates' } });
  assert.deepEqual(two.map((a) => a.id), ['go', 'templates']);
});

test('loadAdapter("go") возвращает тот же адаптер', async () => {
  const { loadAdapter } = await stacks();
  const a = await loadAdapter('go');
  assert.equal(a.id, 'go');
  assert.equal(a.kind, 'backend');
});

test('go.mjs: поля по stack-adapter.md §4', async () => {
  const go = await adapter('go');
  assert.equal(go.root, 'backend');
  assert.deepEqual(go.detect, ['go.mod']);
  assert.ok(go.code.ext.includes('.go'));
  assert.equal(go.tests.isTest('internal/app/x_test.go'), true);
  assert.equal(go.tests.isTest('internal/app/x.go'), false);
  assert.deepEqual(go.tests.candidates('internal/app/x.go'), ['internal/app/x_test.go']);
  assert.ok(go.lock.includes('go.sum'));
  assert.equal(go.steps.format.failIfOutput, true);
  assert.equal(go.steps.audit.network, true);
  assert.equal(typeof go.steps.audit.parse, 'function');
  assert.ok(go.steps.test.ci.args.includes('-race'));
  assert.equal(go.run.health.path, '/healthz');
  assert.equal(go.run.port, 8080);
  assert.deepEqual(go.env.generated.sort(), ['DATABASE_URL', 'SESSION_SECRET']);
  const ids = go.doctor.map((d) => d.id);
  assert.ok(ids.includes('go') && ids.includes('psql'));
  for (const d of go.doctor) {
    for (const os of ['windows', 'mac', 'linux']) assert.ok(d.install[os].length > 0, `${d.id}: нет команды для ${os}`);
  }
  assert.ok(!go.permissions.some((p) => /git push|ssh/.test(p)), 'push и ssh не разрешаются адаптером');
});

test('templates.mjs: фасет без steps/run/env, с ui, l10n и chrome в doctor', async () => {
  const t = await adapter('templates');
  assert.equal(t.kind, 'frontend');
  assert.equal(t.steps, undefined);
  assert.equal(t.run, undefined);
  assert.equal(t.env, undefined);
  assert.ok(t.ui.ext.includes('.html'));
  assert.ok(typeof t.l10n.glob === 'string');
  assert.deepEqual(t.doctor.map((d) => d.id), ['chrome']);
  assert.equal(t.doctor[0].when, 'frontend');
});

test('go parse: ошибка сети → network: false', async () => {
  const go = await adapter('go');
  const r = go.steps.audit.parse('govulncheck: dial tcp: lookup vuln.go.dev: no such host\n', 1);
  assert.equal(r.network, false);
});

test('go parse: поток govulncheck с finding и трассой → находка с id, пакетом и fixed', async () => {
  const go = await adapter('go');
  const stream = [
    { config: { protocol_version: 'v1.0.0', scanner_name: 'govulncheck' } },
    { osv: { id: 'GO-2026-0001', summary: 'пример', affected: [{ package: { name: 'example.org/lib' } }] } },
    {
      finding: {
        osv: 'GO-2026-0001',
        fixed_version: 'v1.2.3',
        trace: [
          { module: 'example.org/lib', version: 'v1.0.0', package: 'example.org/lib', function: 'Do' },
          { module: 'example.org/app', package: 'example.org/app/internal', function: 'Run' },
        ],
      },
    },
  ].map((o) => JSON.stringify(o, null, 2)).join('\n');
  const r = go.steps.audit.parse(stream, 3);
  assert.equal(r.network, true);
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].id, 'GO-2026-0001');
  assert.equal(r.findings[0].package, 'example.org/lib');
  assert.match(String(r.findings[0].fixed), /1\.2\.3/);
});

test('go parse: чистый вывод без finding → network: true, находок нет', async () => {
  const go = await adapter('go');
  const r = go.steps.audit.parse(JSON.stringify({ config: { scanner_name: 'govulncheck' } }), 0);
  assert.equal(r.network, true);
  assert.deepEqual(r.findings, []);
});

// Контракт адаптера v2 (docs/arch/stack-adapter.md §1–§2): checkAdapter, поставляемые адаптеры, фасет templates.
// Поставляемые — идентификаторы IDS, у которых есть файл scripts/stacks/<id>.mjs (python и php появляются вместе с каркасами).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ROOT, importRepo } from '../helpers.mjs';

const SKETCHES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sketches');
const { IDS, checkAdapter, adaptersFor, loadAdapter, facetFor } = await importRepo('scripts/stacks/index.mjs');
const makeTemplates = (await importRepo('scripts/stacks/templates.mjs')).default;
const shared = await importRepo('scripts/stacks/shared.mjs');

const FACETS = new Set(['templates', 'vite']);
const BACKENDS = IDS.filter((id) => !FACETS.has(id) && fs.existsSync(path.join(ROOT, 'scripts', 'stacks', `${id}.mjs`)));
const adapter = async (id) => (await importRepo(`scripts/stacks/${id}.mjs`)).default;

// Windows: spawn без оболочки находит только .exe; обёртки .bat/.cmd и vendor/bin/x не запускаются
const ALLOWED_CMD = new Set(['go', 'gofmt', 'uv', 'php', 'node']);
const ADDR = { host: '127.0.0.1', port: 18123, adminPort: 19123 };

/** Все команды адаптера: шаги, запуск, миграции, serve(addr), adminFirst(login). */
function commandsOf(a) {
  const out = [];
  const add = (name, c) => { if (c) out.push([name, c]); };
  const s = a.steps ?? {};
  (s.deps ?? []).forEach((c, i) => add(`steps.deps[${i}]`, c));
  for (const k of ['format', 'types', 'build', 'audit', 'e2e']) add(`steps.${k}`, s[k]);
  (s.lint ?? []).forEach((c, i) => add(`steps.lint[${i}]`, c));
  add('steps.test', s.test);
  add('steps.test.ci', s.test?.ci);
  const r = a.run ?? {};
  for (const k of ['dev', 'fmt', 'qaUser']) add(`run.${k}`, r[k]);
  for (const k of ['up', 'down', 'status']) add(`run.migrate.${k}`, r.migrate?.[k]);
  if (typeof r.serve === 'function') add('run.serve(addr)', r.serve({ ...ADDR, adminPort: r.adminPort ? ADDR.adminPort : null }));
  if (typeof r.adminFirst === 'function') add('run.adminFirst(login)', r.adminFirst('first-admin'));
  return out;
}

test('поставляется хотя бы go; список берётся из IDS по файлам', () => {
  assert.ok(BACKENDS.includes('go'), BACKENDS.join(','));
  for (const id of BACKENDS) assert.ok(IDS.includes(id));
});

for (const id of BACKENDS) {
  test(`${id}.mjs: checkAdapter → []`, async () => {
    assert.deepEqual(checkAdapter(await adapter(id)), []);
  });

  test(`${id}.mjs: cmd только из {go, gofmt, uv, php, node} (или process.execPath), без путей к обёрткам`, async () => {
    for (const [name, c] of commandsOf(await adapter(id))) {
      const ok = ALLOWED_CMD.has(c.cmd) || c.cmd === process.execPath;
      assert.ok(ok, `${id} ${name}: cmd «${c.cmd}» — нужен exe из PATH (go, gofmt, uv, php, node)`);
    }
  });

  test(`${id}.mjs: run.serve(addr) несёт порт, adminFirst — логин, ready на служебном — есть adminPort`, async () => {
    const a = await adapter(id);
    assert.equal(typeof a.run.serve, 'function');
    const one = JSON.stringify(a.run.serve({ host: '127.0.0.1', port: 18001, adminPort: a.run.adminPort ? 19001 : null }));
    assert.match(one, /18001/, 'serve: публичный порт не дошёл до команды');
    if (a.run.adminPort) assert.match(one, /19001/, 'serve: служебный порт не дошёл до команды');
    if (a.run.adminFirst) assert.match(JSON.stringify(a.run.adminFirst('boss-login')), /boss-login/);
    if (a.run.ready?.on === 'admin') assert.equal(typeof a.run.adminPort, 'number');
    assert.equal(a.run.adminAddr, undefined, 'adminAddr заменён adminPort');
  });

  test(`${id}.mjs: doctor — установка без .harness/ (до шага 0.3 её нет), needs ссылается на своё требование`, async () => {
    const a = await adapter(id);
    const reqIds = a.doctor.map((d) => d.id);
    assert.equal(new Set(reqIds).size, reqIds.length, 'id требований повторяются');
    for (const d of a.doctor) {
      for (const os of ['windows', 'mac', 'linux']) {
        assert.ok(d.install[os].length > 0, `${d.id}: нет команды для ${os}`);
        for (const c of d.install[os]) assert.doesNotMatch(c, /\.harness[\\/]/, `${d.id}.${os}: путь через .harness/ — нужен {scripts}`);
      }
      if (d.needs) assert.ok(reqIds.includes(d.needs), `${d.id}.needs: нет требования ${d.needs}`);
    }
  });

  test(`${id}.mjs: разрешения без push, ssh и установки пакетов (uv add, composer require — за человеком)`, async () => {
    const a = await adapter(id);
    for (const p of a.permissions) assert.doesNotMatch(p, /git push|ssh|uv add|composer require|artisan:\*|Bash\(php artisan:\*\)/, p);
  });

  test(`${id}.mjs: фасет templates (если объявлен) собирается и проходит контракт`, async () => {
    const a = await adapter(id);
    if (!a.facets?.templates) return;
    const facet = makeTemplates(a.facets.templates, a);
    assert.deepEqual(checkAdapter(facet), []);
    assert.equal(facet.root, a.root);
    assert.ok(['go', 'jinja', 'blade'].includes(facet.ui.syntax));
  });
}

test('набросок vite (v2) проходит контракт — вместимость для 0.4', async () => {
  const sketch = (await import(pathToFileURL(path.join(SKETCHES, 'vite.mjs')).href)).default;
  assert.deepEqual(checkAdapter(sketch), []);
});

test('наброски python и php удалены: их место заняли настоящие адаптеры (пакеты B и C)', () => {
  for (const id of ['python', 'php']) assert.ok(!fs.existsSync(path.join(SKETCHES, `${id}.mjs`)), `tests/unit/sketches/${id}.mjs`);
});

// ---- отказы checkAdapter --------------------------------------------------------

/** Go с подменой: mutate(копия) — меняет копию. */
async function goWith(mutate) {
  const go = await adapter('go');
  const copy = { ...go, steps: { ...go.steps }, run: { ...go.run }, env: { ...go.env }, doctor: go.doctor.map((d) => ({ ...d })), facets: { templates: { ...go.facets.templates, ui: { ...go.facets.templates.ui } } } };
  mutate(copy);
  return checkAdapter(copy).join('\n');
}

test('сломанный адаптер: нет id, неверный kind, tests.isTest не функция — список проблем', async () => {
  const go = await adapter('go');
  const problems = checkAdapter({ ...go, id: undefined, kind: 'mobile', tests: { ...go.tests, isTest: 'нет' } });
  assert.ok(problems.length >= 3, JSON.stringify(problems));
});

test('нет permissions / doctor / gitignore — проблемы названы по полю', async () => {
  const { permissions, doctor, gitignore, ...rest } = await adapter('go');
  const problems = checkAdapter(rest).join('\n');
  for (const f of ['permissions', 'doctor', 'gitignore']) assert.match(problems, new RegExp(f));
});

const BAD = [
  ['audit без network и parse', (a) => { a.steps.audit = { cmd: 'go', args: ['x'] }; }, /steps\.audit/],
  ['cmd — путь к обёртке vendor/bin', (a) => { a.steps.format = { cmd: 'vendor/bin/pint', args: ['--test'] }; }, /steps\.format\.cmd/],
  ['cmd — .bat', (a) => { a.steps.types = { cmd: 'phpstan.bat' }; }, /steps\.types\.cmd/],
  ['deps не массив', (a) => { a.steps.deps = { cmd: 'uv', args: ['sync'] }; }, /steps\.deps/],
  ['e2e без cmd', (a) => { a.steps.e2e = { args: ['x'] }; }, /steps\.e2e/],
  ['timeoutMs не число', (a) => { a.steps.build = { cmd: 'go', timeoutMs: 'долго' }; }, /timeoutMs/],
  ['run.serve не функция', (a) => { a.run.serve = { cmd: 'go' }; }, /run\.serve/],
  ['run.serve возвращает не команду', (a) => { a.run.serve = () => null; }, /run\.serve/],
  ['run.adminAddr (v1)', (a) => { a.run.adminAddr = '127.0.0.1:9090'; }, /adminAddr/],
  ['ready на служебном без adminPort', (a) => { delete a.run.adminPort; }, /adminPort/],
  ['ready.on неизвестно', (a) => { a.run.ready = { path: '/readyz', on: 'side' }; }, /ready\.on/],
  ['adminFirst не функция', (a) => { a.run.adminFirst = 'x'; }, /adminFirst/],
  ['generated: неизвестная кодировка', (a) => { a.env.generated = [{ name: 'APP_KEY', encoding: 'base32' }]; }, /generated/],
  ['generated: нет имени', (a) => { a.env.generated = [{ bytes: 32 }]; }, /generated/],
  ['doctor.check неизвестен', (a) => { a.doctor[0].check = 'guess'; }, /check/],
  ['doctor.needs на несуществующее', (a) => { a.doctor[0].needs = 'nope'; }, /needs/],
  ['ui.syntax неизвестен', (a) => { a.facets.templates.ui.syntax = 'erb'; }, /syntax/],
  ['фасет без detect', (a) => { delete a.facets.templates.detect; }, /facets\.templates\.detect/],
  ['ci.env не строки', (a) => { a.ci = { setup: [], env: { X: 1 } }; }, /ci\.env/],
];

for (const [name, mutate, re] of BAD) {
  test(`checkAdapter: ${name} — проблема`, async () => {
    assert.match(await goWith(mutate), re);
  });
}

test('generated: строка и объектная форма { name, bytes, encoding, prefix } допустимы', async () => {
  assert.equal(await goWith((a) => { a.env.generated = ['SESSION_SECRET', { name: 'APP_KEY', bytes: 32, encoding: 'base64', prefix: 'base64:' }]; }), '');
});

// ---- выбор адаптеров ------------------------------------------------------------

test('adaptersFor: go + none → [go]; go + templates → [go, templates] с раскладкой go', async () => {
  const one = await adaptersFor({ backend: { language: 'go' }, frontend: { kind: 'none' } });
  assert.deepEqual(one.map((a) => a.id), ['go']);
  const two = await adaptersFor({ backend: { language: 'go' }, frontend: { kind: 'templates' } });
  assert.deepEqual(two.map((a) => a.id), ['go', 'templates']);
  assert.equal(two[1].ui.syntax, 'go');
  assert.equal(two[1].root, 'backend');
});

test('facetFor: бэкенд без facets.templates при kind templates — понятная ошибка', () => {
  assert.throws(() => facetFor({ id: 'demo', root: 'backend' }, 'templates'), /demo.*facets\.templates|раскладк/);
});

test('loadAdapter("go") — бэкенд; неизвестный стек — ошибка', async () => {
  const a = await loadAdapter('go');
  assert.equal(a.id, 'go');
  assert.equal(a.kind, 'backend');
  await assert.rejects(loadAdapter('cobol'), /неизвестный стек/);
});

// ---- go.mjs ----------------------------------------------------------------------

test('go.mjs: поля v2', async () => {
  const go = await adapter('go');
  assert.equal(go.root, 'backend');
  assert.deepEqual(go.detect, ['go.mod']);
  assert.equal(go.tests.isTest('internal/app/x_test.go'), true);
  assert.deepEqual(go.tests.candidates('internal/app/x.go'), ['internal/app/x_test.go']);
  assert.equal(go.steps.format.failIfOutput, true);
  assert.ok(go.steps.test.ci.args.includes('-race'));
  assert.deepEqual(go.steps.e2e.args.slice(0, 3), ['test', '-tags', 'e2e']);
  assert.equal(go.run.health.path, '/healthz');
  assert.deepEqual(go.run.ready, { path: '/readyz', on: 'admin' });
  assert.equal(go.run.port, 8080);
  assert.equal(go.run.adminPort, 9090);
  const serve = go.run.serve({ host: '127.0.0.1', port: 8181, adminPort: 9191 });
  assert.equal(serve.env.LISTEN_ADDR, '127.0.0.1:8181');
  assert.equal(serve.env.INTERNAL_ADDR, '127.0.0.1:9191');
  assert.deepEqual(go.run.adminFirst('anna').args.slice(-2), ['--login', 'anna']);
  assert.deepEqual(go.env.generated.map((g) => (typeof g === 'string' ? g : g.name)).sort(), ['DATABASE_URL', 'SESSION_SECRET']);
  assert.deepEqual(go.doctor.find((d) => d.id === 'psql'), shared.psql, 'psql — из shared.mjs');
  assert.match(shared.psql.install.windows[0], /\{scripts\}\/setup\/pg-install\.mjs/);
  assert.deepEqual(go.ci.services, shared.postgresService);
  assert.equal(go.facets.templates.ui.syntax, 'go');
});

test('templates.mjs: фабрика — фасет без steps/run/env, с ui, l10n, Chrome и без парности', () => {
  const t = makeTemplates({ detect: ['web/templates'], code: { ext: ['.html'], skip: [] }, ui: { ext: ['.html'], pages: 'web/templates/**/*.html', syntax: 'jinja' }, l10n: { glob: 'web/locales/*.json' } }, { root: 'backend' });
  assert.equal(t.id, 'templates');
  assert.equal(t.kind, 'frontend');
  for (const k of ['steps', 'run', 'env']) assert.equal(t[k], undefined, k);
  assert.equal(t.tests.pairing, false);
  assert.deepEqual(t.doctor.map((d) => d.id), ['chrome']);
  assert.equal(t.doctor[0].when, 'frontend');
  assert.equal(t.ui.syntax, 'jinja');
});

// ---- разбор govulncheck ---------------------------------------------------------

test('go parse: ошибка сети → network: false', async () => {
  const go = await adapter('go');
  assert.equal(go.steps.audit.parse('govulncheck: dial tcp: lookup vuln.go.dev: no such host\n', 1).network, false);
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

// ---- secretScanSkip: исключения запасного поиска секретов (необязательное поле) -----------------

test('secretScanSkip необязателен; если есть — массив строк, иначе проблема по полю', async () => {
  assert.deepEqual(await goWith((a) => { delete a.secretScanSkip; }), '');
  assert.match(await goWith((a) => { a.secretScanSkip = 'vendor/**'; }), /secretScanSkip/);
  assert.match(await goWith((a) => { a.secretScanSkip = [1]; }), /secretScanSkip/);
});

test('go.mjs: secretScanSkip — только зависимости и кеши (не tools/**, не *_gen.go)', async () => {
  const go = await adapter('go');
  assert.deepEqual(go.secretScanSkip, ['vendor/**', '.cache/**']);
});

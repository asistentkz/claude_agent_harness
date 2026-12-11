// Критерий 3: каркас каждого стека в пустой папке — validate-manifest и ah-check зелёные без warn.
// Стеки — из реестра tests/skeleton/stacks/<id>.mjs (файл приходит вместе с каркасом).
// Статический паритет — без рантаймов на всех ОС: метки data-qa, общий app.css, имена в .env.example, lock, запретные папки.
// Нет рантайма — «не проверено» (skip); при AH_REQUIRE_STACK=<id> — провал. База — AH_TEST_PG_URL (AH_REQUIRE_DB=1 — обязательна).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REQUIRED_STACKS, ROOT, commitAll, gitInit, importRepo, parseJsonOut, run, stackReady, TEST_ENV } from '../helpers.mjs';
import { TEMPLATES_YAML, dbReady, freshDb, generatedEnv, loadStacks, projectFrom, runCmd, runtimeLack, yamlFor } from './lib.mjs';

const LONG = 30 * 60_000;
const STACKS = await loadStacks();
const GO = STACKS.find((s) => s.id === 'go');
const { uiLint } = await importRepo('scripts/ui-lint.mjs');
const { Report } = await importRepo('scripts/lib/report.mjs');
const makeTemplates = (await importRepo('scripts/stacks/templates.mjs')).default;
const { IDS } = await importRepo('scripts/stacks/index.mjs');

/** Окружение ah-check без чужих баз: тест сам решает, есть ли тестовая база. */
function envFor(extra = {}) {
  const env = { ...TEST_ENV };
  for (const k of ['DATABASE_URL', 'TEST_DATABASE_URL', 'QA_DATABASE_URL']) delete env[k];
  return { ...env, ...extra };
}

function skeleton(t, stack, yaml) {
  const dir = projectFrom(t, stack, yaml);
  gitInit(dir);
  commitAll(dir, 'chore: каркас');
  return dir;
}

function greenWithoutWarn(dir, env) {
  const v = run('scripts/validate-manifest.mjs', [path.join(dir, 'project.yaml'), '--json'], { cwd: dir, env });
  const vres = parseJsonOut(v, 'validate-manifest');
  assert.equal(v.code, 0, v.out);
  assert.deepEqual(vres.warnings, [], 'validate-manifest: предупреждений быть не должно');
  const c = run('scripts/ah-check.mjs', ['--json'], { cwd: dir, env, timeout: LONG });
  const cres = parseJsonOut(c, 'ah-check');
  assert.equal(c.code, 0, c.out);
  const notOk = cres.steps.filter((s) => s.status !== 'ok' && s.status !== 'skip');
  assert.deepEqual(notOk, [], 'ah-check: все шаги зелёные, без warn');
  return cres;
}

const labels = (file) => [...new Set([...fs.readFileSync(file, 'utf8').matchAll(/data-qa\s*=\s*["']([a-z][\w-]*)["']/g)].map((m) => m[1]))].sort();

const envNames = (file) => new Set(fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(l)?.[1]).filter(Boolean));

test('реестр каркасов: есть go; у каждого стека есть каталог каркаса и адаптер', () => {
  assert.ok(GO, 'нет tests/skeleton/stacks/go.mjs');
  for (const s of STACKS) {
    assert.ok(fs.existsSync(s.dir), `${s.id}: нет ${s.template}`);
    assert.ok(s.adapter, `${s.id}: нет scripts/stacks/${s.id}.mjs`);
  }
});

for (const stack of STACKS) {
  const id = stack.id;

  // ---- статический паритет: без рантаймов, на всех ОС ---------------------------

  test(`[${id}] каркас на месте: признаки стека и lock-файлы адаптера`, () => {
    for (const d of stack.adapter.detect) assert.ok(fs.existsSync(path.join(stack.dir, d)), `${id}: нет ${d}`);
    for (const l of stack.adapter.lock) assert.ok(fs.existsSync(path.join(stack.dir, ...l.split('/'))), `${id}: нет lock-файла ${l}`);
  });

  test(`[${id}] app.css байт в байт как у Go`, () => {
    const css = path.join(stack.dir, ...stack.css.split('/'));
    assert.ok(fs.existsSync(css), `${id}: нет ${stack.css}`);
    assert.ok(fs.readFileSync(css).equals(fs.readFileSync(path.join(GO.dir, ...GO.css.split('/')))), `${id}: ${stack.css} отличается от каркаса Go`);
  });

  test(`[${id}] метки data-qa на страницах те же, что у Go`, () => {
    assert.deepEqual(Object.keys(stack.pages).sort(), Object.keys(GO.pages).sort(), 'набор страниц');
    for (const [page, rel] of Object.entries(stack.pages)) {
      const file = path.join(stack.dir, ...rel.split('/'));
      assert.ok(fs.existsSync(file), `${id}: нет ${rel}`);
      assert.deepEqual(labels(file), labels(path.join(GO.dir, ...GO.pages[page].split('/'))), `${id}: метки страницы ${page}`);
    }
  });

  test(`[${id}] .env.example называет все переменные адаптера (defaults и generated)`, () => {
    const file = path.join(stack.dir, '.env.example');
    assert.ok(fs.existsSync(file), `${id}: нет .env.example`);
    const names = envNames(file);
    const want = [...Object.keys(stack.adapter.env.defaults), ...stack.adapter.env.generated.map((g) => (typeof g === 'string' ? g : g.name))];
    for (const n of want) assert.ok(names.has(n), `${id}: в .env.example нет ${n}`);
  });

  test(`[${id}] в каркасе нет сборок, зависимостей и секретов (${stack.forbidden.join(', ')})`, () => {
    for (const f of stack.forbidden) assert.ok(!fs.existsSync(path.join(stack.dir, ...f.split('/'))), `${id}: в каркасе лишнее ${f}`);
  });

  test(`[${id}] разметка каркаса проходит ui-lint по синтаксису стека`, (t) => {
    if (!stack.adapter.facets?.templates) {
      t.skip(`у ${id} нет раскладки шаблонов`);
      return;
    }
    const facet = makeTemplates(stack.adapter.facets.templates, stack.adapter);
    const dir = projectFrom(t, stack, yamlFor(id, TEMPLATES_YAML));
    const rep = uiLint(dir, [facet], { languages: ['ru'] }, new Report('ui'));
    assert.deepEqual(rep.errors, [], JSON.stringify(rep.errors, null, 2));
  });

  // ---- живой прогон: ah-check на копии каркаса -------------------------------------

  test(`[${id}] каркас без экрана (none + storage none): зелёный без warn`, { timeout: LONG }, (t) => {
    if (!stackReady(t, id, runtimeLack(stack))) return;
    greenWithoutWarn(skeleton(t, stack, yamlFor(id)), envFor());
  });

  test(`[${id}] каркас с экраном (templates + own-accounts + postgres), без тестовой базы: зелёный без warn, testdb — skip`, { timeout: LONG }, (t) => {
    if (!stackReady(t, id, runtimeLack(stack))) return;
    const res = greenWithoutWarn(skeleton(t, stack, yamlFor(id, TEMPLATES_YAML)), envFor());
    assert.equal(res.steps.find((s) => s.name === `${id}:testdb`)?.status, 'skip');
  });

  test(`[${id}] каркас с экраном и тестовой базой: testdb ok — тесты с базой не пропускаются`, { timeout: LONG }, (t) => {
    if (!stackReady(t, id, runtimeLack(stack))) return;
    if (!dbReady(t)) return;
    const url = freshDb(t, `skel_${id}`);
    const dir = skeleton(t, stack, yamlFor(id, TEMPLATES_YAML));
    // Как после init-env: ключи из env.generated (APP_KEY у PHP нужен миграциям с базой).
    const res = greenWithoutWarn(dir, envFor({ ...generatedEnv(stack.adapter), TEST_DATABASE_URL: url }));
    const testdb = res.steps.find((s) => s.name === `${id}:testdb`);
    assert.equal(testdb?.status, 'ok', JSON.stringify(testdb));
    assert.ok(!JSON.stringify(res).includes(url), 'строка подключения попала в вывод');
    // зелёный ah-check не доказывает, что тесты с базой шли: пропуск тоже зелёный. Прямой прогон с выводом пропусков.
    if (!stack.dbTest) {
      t.diagnostic(`у ${id} нет dbTest в реестре — прогон тестов с базой напрямую не проверен`);
      return;
    }
    const r = runCmd(dir, stack.adapter, stack.dbTest, { ...generatedEnv(stack.adapter), TEST_DATABASE_URL: url });
    assert.equal(r.code, 0, `${stack.dbTest.cmd} ${stack.dbTest.args.join(' ')}:\n${r.out.slice(-3000)}`);
    assert.ok(!r.out.includes(stack.dbTest.skipMarker), `тесты с базой пропущены («${stack.dbTest.skipMarker}»):\n${r.out.slice(-3000)}`);
  });
}

test('каркас Go: tools/go.mod держит golangci-lint и govulncheck', () => {
  assert.ok(fs.existsSync(path.join(GO.dir, 'go.mod')));
  const tools = fs.readFileSync(path.join(GO.dir, 'tools', 'go.mod'), 'utf8');
  assert.match(tools, /golangci-lint/);
  assert.match(tools, /govulncheck/);
});

test('обязательные стеки (AH_REQUIRE_STACK) есть везде: реестр каркасов, адаптер, фикстуры check', () => {
  for (const id of REQUIRED_STACKS) {
    assert.ok(STACKS.some((s) => s.id === id), `${id}: нет tests/skeleton/stacks/${id}.mjs`);
    assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'stacks', `${id}.mjs`)), `${id}: нет scripts/stacks/${id}.mjs`);
    assert.ok(fs.existsSync(path.join(ROOT, 'tests', 'check', 'fixtures', id)), `${id}: нет tests/check/fixtures/${id}/`);
  }
});

test('у каждого поставляемого адаптера бэкенда (IDS с файлом в scripts/stacks) есть запись в реестре каркасов', () => {
  const backends = IDS.filter((id) => fs.existsSync(path.join(ROOT, 'scripts', 'stacks', `${id}.mjs`)) && !['templates', 'vite'].includes(id));
  assert.ok(backends.includes('go'), backends.join(','));
  for (const id of backends) assert.ok(STACKS.some((s) => s.id === id), `${id}: адаптер есть, а tests/skeleton/stacks/${id}.mjs нет`);
});

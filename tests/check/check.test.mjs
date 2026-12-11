// Критерий 5: ah-check на негативных фикстурах каждого стека — красный и называет шаг.
// Стеки — каталоги tests/check/fixtures/<стек>/. В каталоге стека: _base/ (общая основа, например с lock-файлом) и
// случаи-оверлеи <случай>/ поверх неё (у Go основы нет — каждый случай целиком). Ожидание — expect.json случая
// ({ "red": "<шаг>" } или { "noTool": true }), иначе по имени: bad-format → <стек>:format, lint-fail → :lint,
// types-fail → :types, test-fail → :test, secret-in-code → secrets, no-tool → нет инструмента.
// Кроме deps-fail и no-tool: у стека с шагом deps он зелёный, а красный шаг действительно запускался (не «не запускался»):
// иначе фикстура «красна» не тем, что проверяет. Основа _base сама по себе проходит все шаги <стек>:* (случай green).
// Нет рантайма — «не проверено» (skip); при AH_REQUIRE_STACK=<стек> — провал. Случай no-tool рантайма не требует.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  adapterLack, commitAll, copyDir, envWithPath, git, gitInit, importRepo, makeProject, nodeOnlyPath, parseJsonOut, readText, run, stackReady,
} from '../helpers.mjs';
import { loadStacks, toolLack, yamlFor } from '../skeleton/lib.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const LONG = 15 * 60_000;
const REGISTRY = await loadStacks();
const STACK_IDS = fs.readdirSync(FIXTURES).filter((d) => fs.statSync(path.join(FIXTURES, d)).isDirectory()).sort();
const ADAPTERS = Object.fromEntries(await Promise.all(STACK_IDS.filter((id) => !adapterLack(id))
  .map(async (id) => [id, (await importRepo(`scripts/stacks/${id}.mjs`)).default])));

// Ключ собирается из частей: в файлах репозитория готового секрета нет.
const FAKE_KEY = ['AK', 'IA', 'QZ7R2M4T6V8X3N5P'].join('');
const BY_NAME = { 'bad-format': 'format', 'lint-fail': 'lint', 'types-fail': 'types', 'test-fail': 'test' };

/** Случаи стека: [{ name, red?, noTool? }]. */
function casesOf(id) {
  return fs.readdirSync(path.join(FIXTURES, id))
    .filter((d) => d !== '_base' && fs.statSync(path.join(FIXTURES, id, d)).isDirectory())
    .sort()
    .map((name) => {
      const f = path.join(FIXTURES, id, name, 'expect.json');
      if (fs.existsSync(f)) return { name, ...JSON.parse(fs.readFileSync(f, 'utf8')) };
      if (name === 'no-tool') return { name, noTool: true };
      if (name === 'secret-in-code') return { name, red: 'secrets' };
      assert.ok(BY_NAME[name], `tests/check/fixtures/${id}/${name}: нет expect.json и имя не из соглашения`);
      return { name, red: `${id}:${BY_NAME[name]}` };
    });
}

/** Что мешает гонять шаги стека: нет адаптера или рантайма (doctor адаптера). */
function lackOf(id) {
  const lack = adapterLack(id);
  if (lack) return lack;
  const entry = REGISTRY.find((s) => s.id === id);
  return entry?.lack?.() || toolLack(ADAPTERS[id]);
}

function replaceSecret(dir) {
  for (const name of fs.readdirSync(dir)) {
    const f = path.join(dir, name);
    if (fs.statSync(f).isDirectory()) replaceSecret(f);
    else {
      const text = fs.readFileSync(f, 'utf8');
      if (text.includes('__SECRET__')) fs.writeFileSync(f, text.replaceAll('__SECRET__', FAKE_KEY));
    }
  }
}

/** Проект харнесса стека id: _base + случай в backend/, всё закоммичено на main. */
function projectFrom(t, id, fixture) {
  const dir = makeProject(t, {}, yamlFor(id));
  const backend = path.join(dir, 'backend');
  if (fs.existsSync(path.join(FIXTURES, id, '_base'))) copyDir(path.join(FIXTURES, id, '_base'), backend);
  copyDir(path.join(FIXTURES, id, fixture), backend);
  fs.rmSync(path.join(backend, 'expect.json'), { force: true });
  replaceSecret(backend);
  gitInit(dir);
  commitAll(dir, 'chore: фикстура');
  return dir;
}

function check(dir, args = [], env) {
  const r = run('scripts/ah-check.mjs', ['--json', ...args], { cwd: dir, env, timeout: LONG });
  return { r, res: parseJsonOut(r, 'ah-check') };
}

function assertRedStep(r, res, step) {
  assert.equal(r.code, 1, `ah-check должен быть красным\n${r.out}`);
  assert.equal(res.ok, false);
  const s = res.steps.filter((x) => x.name === step || x.name.startsWith(step));
  assert.ok(s.length > 0, `нет шага ${step}: ${res.steps.map((x) => x.name)}`);
  assert.ok(s.some((x) => x.status === 'red'), `шаг ${step} не красный: ${JSON.stringify(s)}`);
  return s.filter((x) => x.status === 'red');
}

/** Зависимости стека встали: иначе остальные шаги красные «не запускался», и фикстура ничего не проверяет. */
function assertDepsOk(res, id) {
  if (!ADAPTERS[id]?.steps?.deps?.length) return;
  const deps = res.steps.find((x) => x.name === `${id}:deps`);
  assert.equal(deps?.status, 'ok', `${id}:deps должен быть зелёным: ${JSON.stringify(deps)}`);
}

/** Есть основа _base — она одна проходит все шаги стека. */
const hasBase = (id) => fs.existsSync(path.join(FIXTURES, id, '_base'));

/** PATH только с node и без известных папок: рантайма стека нет совсем. */
const noToolEnv = () => envWithPath(nodeOnlyPath(), { AH_TOOLS_PATH_ONLY: '1' });

test('фикстуры check: есть go; у каждого стека не меньше пяти случаев, включая no-tool', () => {
  assert.ok(STACK_IDS.includes('go'), STACK_IDS.join(','));
  for (const id of STACK_IDS) {
    const cases = casesOf(id);
    assert.ok(cases.length >= 5, `${id}: случаев ${cases.length}`);
    assert.ok(cases.some((c) => c.noTool), `${id}: нет случая no-tool`);
  }
});

for (const id of STACK_IDS) {
  for (const c of casesOf(id)) {
    if (c.noTool) {
      test(`[${id}] фикстура ${c.name}: нет рантайма → шаги ${id}:* красные «нет инструмента», не «пропущено»`, { timeout: LONG }, (t) => {
        if (!stackReady(t, id, adapterLack(id))) return;
        const dir = projectFrom(t, id, c.name);
        const { r, res } = check(dir, [], noToolEnv());
        assert.equal(r.code, 1, r.out);
        const own = res.steps.filter((x) => x.name.startsWith(`${id}:`) && x.name !== `${id}:testdb`);
        assert.ok(own.length > 0, `нет шагов ${id}:*`);
        assert.ok(own.every((x) => x.status === 'red'), JSON.stringify(own));
        assert.ok(own.some((x) => /не установлен|нет инструмента/i.test(x.message)), JSON.stringify(own));
        assert.ok(!res.steps.some((x) => x.status === 'skip' && x.name.startsWith(`${id}:`) && x.name !== `${id}:testdb`));
      });
      continue;
    }
    test(`[${id}] фикстура ${c.name} → красный ${c.red}`, { timeout: LONG }, (t) => {
      if (!stackReady(t, id, lackOf(id))) return;
      const { r, res } = check(projectFrom(t, id, c.name));
      const red = assertRedStep(r, res, c.red);
      if (c.red === `${id}:deps`) return;
      assertDepsOk(res, id);
      assert.ok(red.some((x) => !/^не запускался/.test(x.message)), `шаг ${c.red} красный, но не запускался: ${JSON.stringify(red)}`);
    });
  }
  if (hasBase(id)) {
    test(`[${id}] основа _base без оверлея — все шаги ${id}:* зелёные`, { timeout: LONG }, (t) => {
      if (!stackReady(t, id, lackOf(id))) return;
      const dir = makeProject(t, {}, yamlFor(id));
      copyDir(path.join(FIXTURES, id, '_base'), path.join(dir, 'backend'));
      gitInit(dir);
      commitAll(dir, 'chore: фикстура');
      const { res } = check(dir);
      assertDepsOk(res, id);
      const own = res.steps.filter((x) => x.name.startsWith(`${id}:`));
      assert.ok(own.length > 1, `нет шагов ${id}:*: ${res.steps.map((x) => x.name)}`);
      for (const s of own) {
        // testdb без тестовой базы — skip; audit зависит от сети (offline — не красный, а предупреждение)
        const allowed = s.name === `${id}:testdb` || s.name === `${id}:audit` ? ['ok', 'warn', 'skip'] : ['ok'];
        assert.ok(allowed.includes(s.status), `${s.name}: ${s.status} — ${s.message}\n${s.output ?? ''}`);
      }
    });
  }
}

test('человеческий вывод называет красный шаг', { timeout: LONG }, (t) => {
  const dir = projectFrom(t, 'go', 'no-tool');
  const r = run('scripts/ah-check.mjs', [], { cwd: dir, env: noToolEnv(), timeout: LONG });
  assert.equal(r.code, 1);
  assert.match(r.out, /go:(format|lint|types|test)/);
});

test('JSON ah-check: {ok, steps:[{name, status, message}]}', { timeout: LONG }, (t) => {
  const dir = projectFrom(t, 'go', 'no-tool');
  const { res } = check(dir, [], noToolEnv());
  assert.equal(typeof res.ok, 'boolean');
  assert.ok(Array.isArray(res.steps) && res.steps.length > 0);
  for (const s of res.steps) {
    assert.equal(typeof s.name, 'string');
    assert.ok(['ok', 'warn', 'red', 'skip'].includes(s.status), s.status);
    assert.equal(typeof s.message, 'string');
  }
  for (const core of ['manifest', 'secrets', 'pairing']) {
    assert.ok(res.steps.some((s) => s.name === core), `нет общего шага ${core}`);
  }
});

test('нет каталога backend/ — красный «каркас go не найден»', (t) => {
  const dir = makeProject(t);
  const { r, res } = check(dir);
  assert.equal(r.code, 1);
  assert.ok(res.steps.some((s) => s.status === 'red' && /каркас/.test(s.message)), JSON.stringify(res.steps));
});

test('вне проекта ah-check отказывает с понятным сообщением', (t) => {
  const dir = makeProject(t, {}, 'name: other\n');
  const r = run('scripts/ah-check.mjs', [], { cwd: dir });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /project\.yaml|не проект/i);
});

// ---- --fast, pack, qa (--delivery), exceptions; ah-check файлов не пишет ---------------

const TEMPLATES_YAML = readText(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'manifest', 'fixtures', 'valid-templates-admin-accounts.yaml'));
const stepOf = (res, name) => res.steps.find((s) => s.name === name);

test('--fast: только manifest, ui, l10n — без стека, секретов, парности и сети', (t) => {
  const dir = makeProject(t, { 'docs/README.md': '# Документы\n' });
  const { r, res } = check(dir, ['--fast']);
  const names = res.steps.map((s) => s.name);
  assert.ok(names.includes('manifest'), names.join(','));
  for (const n of names) assert.ok(['manifest', 'stack', 'ui', 'l10n'].includes(n), `лишний шаг в --fast: ${n}`);
  assert.equal(r.code, 0, r.out);
});

test('--fast: битый манифест — красный', (t) => {
  const dir = makeProject(t, {}, 'harness: agent-harness\nid: Bad\n');
  const { r, res } = check(dir, ['--fast']);
  assert.equal(r.code, 1, r.out);
  assert.equal(stepOf(res, 'manifest').status, 'red');
});

test('ah-check не пишет docs/run-log.md (журнал ведёт status-mark)', (t) => {
  const dir = makeProject(t, { 'docs/README.md': '# Документы\n' });
  check(dir);
  check(dir, ['--ci']);
  assert.ok(!fs.existsSync(path.join(dir, 'docs', 'run-log.md')));
});

function packProject(t, stored) {
  const dir = makeProject(t, {
    'docs/30-tz-obshchee.md': '# Общее ТЗ\n',
    '.harness-pack/zadacha-1.md': `# Пакет\n\n## Источники\n\n| Файл | Хэш |\n|---|---|\n| \`docs/30-tz-obshchee.md\` | \`${stored}\` |\n`,
  });
  return dir;
}

test('pack: пакет устарел — красный; свежий — ok; нет .harness-pack или --ci — skip', (t) => {
  const fresh = createHash('sha256').update('# Общее ТЗ\n').digest('hex').slice(0, 12);
  assert.equal(stepOf(check(packProject(t, '000000000000')).res, 'pack').status, 'red');
  assert.equal(stepOf(check(packProject(t, fresh)).res, 'pack').status, 'ok');
  assert.equal(stepOf(check(packProject(t, '000000000000'), ['--ci']).res, 'pack').status, 'skip');
  assert.equal(stepOf(check(makeProject(t)).res, 'pack').status, 'skip');
});

const BOARD_TPL = readText(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'templates', 'docs', '00-status.md'));
/** Доска, где у шага 5.3 заданы значок и «Чем закрыт». */
const boardWith53 = (icon, proof) => BOARD_TPL.replace(/^\| 5\.3 \| QA через экран \| ☐ \| \|$/m, `| 5.3 | QA через экран | ${icon} | ${proof} |`);

test('--delivery: шаг qa — без экрана skip; с экраном и прогоном с ловушкой или без вердиктов — красный', (t) => {
  assert.equal(stepOf(check(makeProject(t), ['--delivery']).res, 'qa').status, 'skip');
  const noBoardNoRuns = makeProject(t, {}, TEMPLATES_YAML);
  assert.equal(stepOf(check(noBoardNoRuns, ['--delivery']).res, 'qa').status, 'red', 'ни доски, ни прогона — красный');
  const trap = makeProject(t, { 'qa/runs/2026-12-10/nedoverie.json': '{"prichina":"пункт 2"}\n' }, TEMPLATES_YAML);
  const s = stepOf(check(trap, ['--delivery']).res, 'qa');
  assert.equal(s.status, 'red');
  assert.match(s.output ?? '', /ЛОВУШКА/);
  const empty = makeProject(t, { '00-status.md': boardWith53('✅', 'docs/50-qa-report.md'), 'qa/runs/2026-12-10/verdicts/.keep': '' }, TEMPLATES_YAML);
  assert.equal(stepOf(check(empty, ['--delivery']).res, 'qa').status, 'red', 'рабочая копия: прогон без вердиктов — красный');
  assert.equal(stepOf(check(noBoardNoRuns).res, 'qa'), undefined, 'без --delivery шага qa нет');
});

test('--delivery: MVP с экраном — 5.3 ⏭ по манифесту, шаг qa skip с причиной', (t) => {
  const dir = makeProject(t, { '00-status.md': boardWith53('⏭', 'по манифесту: MVP: на демо смотрит заказчик') }, TEMPLATES_YAML);
  const s = stepOf(check(dir, ['--delivery']).res, 'qa');
  assert.equal(s.status, 'skip', JSON.stringify(s));
  assert.match(s.message, /5\.3[^\n]*⏭/);
  assert.match(s.message, /MVP/);
});

test('--delivery: человек пропустил 5.3 (⏭ с причиной) — шаг qa skip даже со старым прогоном-ловушкой', (t) => {
  const dir = makeProject(t, {
    '00-status.md': boardWith53('⏭', 'экран показывали заказчику вживую (решил: Пётр)'),
    'qa/runs/2026-12-10/nedoverie.json': '{"prichina":"пункт 2"}\n',
  }, TEMPLATES_YAML);
  const s = stepOf(check(dir, ['--delivery']).res, 'qa');
  assert.equal(s.status, 'skip', JSON.stringify(s));
  assert.match(s.message, /решил: Пётр/);
});

test('--delivery: рабочая копия — 5.3 ✅, а qa/runs нет — красный «нет прогона QA»', (t) => {
  const env = { ...process.env };
  delete env.CI;
  const dir = makeProject(t, { '00-status.md': boardWith53('✅', 'docs/50-qa-report.md') }, TEMPLATES_YAML);
  const s = stepOf(check(dir, ['--delivery'], env).res, 'qa');
  assert.equal(s.status, 'red', JSON.stringify(s));
  assert.match(s.message, /нет прогона QA/);
  assert.match(s.message, /\/ah-qa/);
  const open = makeProject(t, { '00-status.md': boardWith53('☐', '') }, TEMPLATES_YAML);
  assert.equal(stepOf(check(open, ['--delivery'], env).res, 'qa').status, 'red', '5.3 не закрыта и прогона нет — красный');
});

test('--delivery --clean-clone (или CI): 5.3 ✅, qa/runs нет (не коммитится) — skip «проверяется в рабочей копии»', (t) => {
  const env = { ...process.env };
  delete env.CI;
  const dir = makeProject(t, { '00-status.md': boardWith53('✅', 'docs/50-qa-report.md') }, TEMPLATES_YAML);
  const s = stepOf(check(dir, ['--delivery', '--clean-clone'], env).res, 'qa');
  assert.equal(s.status, 'skip', JSON.stringify(s));
  assert.match(s.message, /рабочей копии/);
  assert.equal(stepOf(check(dir, ['--delivery'], { ...env, CI: 'true' }).res, 'qa').status, 'skip', 'CI=true — тоже чистый клон');
  const open = makeProject(t, { '00-status.md': boardWith53('☐', '') }, TEMPLATES_YAML);
  assert.equal(stepOf(check(open, ['--delivery', '--clean-clone'], env).res, 'qa').status, 'red', '5.3 не закрыта и прогона нет — красный и в чистом клоне');
  const skipped = makeProject(t, { '00-status.md': boardWith53('⏭', 'по манифесту: MVP') }, TEMPLATES_YAML);
  assert.equal(stepOf(check(skipped, ['--delivery'], env).res, 'qa').status, 'skip', '5.3 ⏭ — skip без флага');
});

test('exceptions: исключение аудита, добавленное в ветке, — отдельная строка warn', (t) => {
  const dir = makeProject(t, { 'security-exceptions.yaml': '[]\n' });
  gitInit(dir);
  commitAll(dir, 'chore: база');
  git(dir, 'checkout', '-q', '-b', 'zadacha-1');
  fs.writeFileSync(path.join(dir, 'security-exceptions.yaml'), [
    '- id: GO-2026-0001', '  package: example.org/lib', '  reason: путь вызова не достижим', '  owner: Иван',
    '  added: 2026-12-10', '  expires: 2027-01-05', '',
  ].join('\n'));
  const s = stepOf(check(dir).res, 'exceptions');
  assert.ok(s, 'нет шага exceptions');
  assert.equal(s.status, 'warn');
  assert.match(s.message, /GO-2026-0001/);
});

// ---- запасной поиск секретов: исключения — secretScanSkip адаптера, а не code.skip ----------------

test('без gitleaks секрет в tools/ и в *_gen.go находится: code.skip не прячет код от поиска секретов', (t) => {
  for (const file of ['backend/tools/keys.go', 'backend/internal/x/keys_gen.go']) {
    const dir = makeProject(t, {
      'backend/go.mod': 'module product\n\ngo 1.22\n',
      '.gitignore': '.env\nsecrets/\n',
      [file]: `package x\n\nconst k = "${FAKE_KEY}"\n`,
    });
    const { res } = check(dir, [], noToolEnv());
    const s = stepOf(res, 'secrets');
    assert.equal(s?.status, 'red', `${file}: ${JSON.stringify(s)}`);
  }
});

test('без gitleaks vendor/ Go (secretScanSkip) не сканируется', (t) => {
  const dir = makeProject(t, {
    'backend/go.mod': 'module product\n\ngo 1.22\n',
    '.gitignore': '.env\nsecrets/\n',
    'backend/vendor/lib/keys.go': `package lib\n\nconst k = "${FAKE_KEY}"\n`,
  });
  const { res } = check(dir, [], noToolEnv());
  assert.equal(stepOf(res, 'secrets')?.status, 'ok', JSON.stringify(stepOf(res, 'secrets')));
});

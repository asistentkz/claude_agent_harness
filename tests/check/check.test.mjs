// Критерий 5: ah-check на негативных Go-фикстурах — красный и называет шаг.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  commitAll, copyDir, envWithPath, git, gitInit, hasTool, makeProject, nodeOnlyPath, parseJsonOut, readText, run,
} from '../helpers.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'go');
const GO = hasTool('go', ['version']);
const LONG = 15 * 60_000;

// Ключ собирается из частей: в файлах репозитория готового секрета нет.
const FAKE_KEY = ['AK', 'IA', 'QZ7R2M4T6V8X3N5P'].join('');

/** Проект харнесса с фикстурой в backend/, всё закоммичено на main. */
function projectFrom(t, fixture) {
  const dir = makeProject(t);
  copyDir(path.join(FIXTURES, fixture), path.join(dir, 'backend'));
  const main = path.join(dir, 'backend', 'main.go');
  fs.writeFileSync(main, readText(main).replace('__SECRET__', FAKE_KEY));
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
}

const CASES = [
  ['bad-format', 'go:format'],
  ['lint-fail', 'go:lint'],
  ['test-fail', 'go:test'],
  ['secret-in-code', 'secrets'],
];

for (const [fixture, step] of CASES) {
  test(`фикстура ${fixture} → красный ${step}`, { timeout: LONG }, (t) => {
    if (!GO) {
      t.skip('не проверено: нет go');
      return;
    }
    const dir = projectFrom(t, fixture);
    const { r, res } = check(dir);
    assertRedStep(r, res, step);
  });
}

test('фикстура no-tool: PATH без go → шаги go:* красные «нет инструмента», не «пропущено»', { timeout: LONG }, (t) => {
  const dir = projectFrom(t, 'no-tool');
  const { r, res } = check(dir, [], envWithPath(nodeOnlyPath()));
  assert.equal(r.code, 1, r.out);
  const goSteps = res.steps.filter((x) => x.name.startsWith('go:'));
  assert.ok(goSteps.length > 0, 'нет шагов go:*');
  assert.ok(goSteps.every((x) => x.status === 'red'), JSON.stringify(goSteps));
  assert.ok(goSteps.some((x) => /не установлен|нет инструмента/i.test(x.message)), JSON.stringify(goSteps));
  assert.ok(!res.steps.some((x) => x.status === 'skip' && x.name.startsWith('go:')));
});

test('человеческий вывод называет красный шаг', { timeout: LONG }, (t) => {
  const dir = projectFrom(t, 'no-tool');
  const r = run('scripts/ah-check.mjs', [], { cwd: dir, env: envWithPath(nodeOnlyPath()), timeout: LONG });
  assert.equal(r.code, 1);
  assert.match(r.out, /go:(format|lint|types|test)/);
});

test('JSON ah-check: {ok, steps:[{name, status, message}]}', { timeout: LONG }, (t) => {
  const dir = projectFrom(t, 'no-tool');
  const { res } = check(dir, [], envWithPath(nodeOnlyPath()));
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

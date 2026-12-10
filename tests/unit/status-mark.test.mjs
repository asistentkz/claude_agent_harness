// status-mark.mjs — единственный писатель доски (board.md §7, §8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, boardRow, commitAll, git, gitInit, makeProject, readText, run, runAsync, writeFiles } from '../helpers.mjs';

const TEMPLATE = path.join(ROOT, 'templates', 'docs', '00-status.md');

function project(t) {
  assert.ok(fs.existsSync(TEMPLATE), 'нет образца доски templates/docs/00-status.md');
  const dir = makeProject(t);
  const tpl = readText(TEMPLATE);
  writeFiles(dir, { '00-status.md': tpl, '.harness/templates/docs/00-status.md': tpl });
  return dir;
}

const mark = (dir, ...args) => run('scripts/status-mark.mjs', args, { cwd: dir });
const board = (dir) => readText(path.join(dir, '00-status.md'));
const status = (dir, step) => {
  const row = boardRow(board(dir), step);
  assert.ok(row, `на доске нет строки ${step}`);
  return row;
};

test('образец доски содержит все шаги 0.1–8.6 со значком ☐', () => {
  assert.ok(fs.existsSync(TEMPLATE), 'нет образца доски');
  const text = readText(TEMPLATE);
  for (const step of ['0.1', '0.2', '0.2а', '0.2б', '0.3', '0.4', '1.1', '1.5', '2.1', '2.9', '3.1', '3.7',
    '4.1', '4.7', '5.1', '5.3а', '5.3б', '5.6', '6.1', '6.3', '7.0', '7.6', '8.1', '8.6']) {
    assert.ok(boardRow(text, step), `в образце нет шага ${step}`);
  }
  assert.equal(boardRow(text, '0.1').status, '☐');
});

test('start: ☐ → ▶, шапка пересобрана из project.yaml', (t) => {
  const dir = project(t);
  const r = mark(dir, 'start', '0.1');
  assert.equal(r.code, 0, r.out);
  assert.equal(status(dir, '0.1').status, '▶');
  assert.match(board(dir).split(/\r?\n/)[0], /^# Напоминалка\s*$/);
  assert.match(board(dir), /\*\*Обновлено:\*\*/);
});

test('второй start при открытом ▶ — ошибка, доска не меняется', (t) => {
  const dir = project(t);
  assert.equal(mark(dir, 'start', '0.1').code, 0);
  const before = board(dir);
  const r = mark(dir, 'start', '0.2');
  assert.notEqual(r.code, 0);
  assert.equal(status(dir, '0.2').status, '☐');
  assert.equal(boardRow(before, '0.1').status, status(dir, '0.1').status);
});

test('done без --proof — ошибка, остаётся ▶', (t) => {
  const dir = project(t);
  mark(dir, 'start', '0.1');
  const r = mark(dir, 'done', '0.1');
  assert.notEqual(r.code, 0);
  assert.equal(status(dir, '0.1').status, '▶');
});

test('done с --proof — ✅ и факт в колонке «Чем закрыт»', (t) => {
  const dir = project(t);
  mark(dir, 'start', '0.1');
  const r = mark(dir, 'done', '0.1', '--proof', 'git 2.45, Node 22, gh 2.60');
  assert.equal(r.code, 0, r.out);
  const row = status(dir, '0.1');
  assert.equal(row.status, '✅');
  assert.match(row.proof, /Node 22/);
});

test('повтор того же перехода — «без изменений», код 0', (t) => {
  const dir = project(t);
  mark(dir, 'start', '0.1');
  mark(dir, 'done', '0.1', '--proof', 'git 2.45');
  const r = mark(dir, 'done', '0.1', '--proof', 'git 2.45');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /без изменений/);
});

test('недопустимый переход ☐ → ✅ — ошибка', (t) => {
  const dir = project(t);
  const r = mark(dir, 'done', '0.4', '--proof', 'что-то');
  assert.notEqual(r.code, 0);
  assert.equal(status(dir, '0.4').status, '☐');
});

test('done шага с артефактом требует файл по ключу artifacts.json (1.1 → docs/05-kontekst.md)', (t) => {
  const dir = project(t);
  mark(dir, 'start', '1.1');
  const no = mark(dir, 'done', '1.1', '--proof', 'docs/05-kontekst.md');
  assert.notEqual(no.code, 0, 'без файла артефакта done не ставится');
  assert.equal(status(dir, '1.1').status, '▶');
  writeFiles(dir, { 'docs/05-kontekst.md': '# Контекст\n' });
  const yes = mark(dir, 'done', '1.1', '--proof', 'docs/05-kontekst.md');
  assert.equal(yes.code, 0, yes.out);
  assert.equal(status(dir, '1.1').status, '✅');
});

test('proof-путь к несуществующему файлу — ошибка', (t) => {
  const dir = project(t);
  mark(dir, 'start', '0.1');
  const r = mark(dir, 'done', '0.1', '--proof', 'docs/net-takogo.md');
  assert.notEqual(r.code, 0);
});

test('skip требует --reason и --by; строка копируется в «Пропущено»', (t) => {
  const dir = project(t);
  assert.notEqual(mark(dir, 'skip', '1.3', '--reason', 'kit mvp').code, 0, 'без --by — ошибка');
  const r = mark(dir, 'skip', '1.3', '--reason', 'набор mvp', '--by', 'Иван');
  assert.equal(r.code, 0, r.out);
  assert.equal(status(dir, '1.3').status, '⏭');
  const text = board(dir);
  const skipped = text.slice(text.indexOf('## Пропущено'));
  assert.match(skipped, /1\.3/);
  assert.match(skipped, /Иван/);
});

test('stuck: ⛔ и строка в «Застряли»; четвёртая попытка — «спроси человека»', (t) => {
  const dir = project(t);
  for (let i = 1; i <= 3; i++) {
    assert.equal(mark(dir, 'start', '0.3').code, 0, `start ${i}`);
    assert.equal(mark(dir, 'stuck', '0.3', '--note', `не выходит ${i}`).code, 0, `stuck ${i}`);
    assert.equal(status(dir, '0.3').status, '⛔');
  }
  const text = board(dir);
  assert.match(text.slice(text.indexOf('## Застряли')), /0\.3[^\n]*3/);
  const again = mark(dir, 'start', '0.3');
  const fourth = again.code === 0 ? mark(dir, 'stuck', '0.3', '--note', 'не выходит 4') : again;
  assert.notEqual(fourth.code, 0, 'четвёртая попытка должна быть запрещена');
  assert.match(fourth.out, /спроси человека/i);
});

test('wait: ▶ → ⏸', (t) => {
  const dir = project(t);
  mark(dir, 'start', '1.4');
  const r = mark(dir, 'wait', '1.4', '--note', 'ответ заказчика');
  assert.equal(r.code, 0, r.out);
  assert.equal(status(dir, '1.4').status, '⏸');
});

test('каждый вызов дописывает строку в docs/run-log.md', (t) => {
  const dir = project(t);
  mark(dir, 'start', '0.1');
  mark(dir, 'done', '0.1', '--proof', 'git 2.45');
  const log = readText(path.join(dir, 'docs', 'run-log.md'));
  assert.ok((log.match(/0\.1/g) ?? []).length >= 2, log);
});

test('apply-manifest: frontend none → ➖ для 2.1–2.9 и 5.3; local-demo → ➖ для 7.0', (t) => {
  const dir = project(t);
  const r = mark(dir, 'apply-manifest');
  assert.equal(r.code, 0, r.out);
  for (const step of ['2.1', '2.9', '3.5', '5.3', '5.3а', '5.3б', '7.0', '7.6']) {
    assert.equal(status(dir, step).status, '➖', step);
  }
  assert.equal(status(dir, '1.1').status, '☐');
});

test('атомарность: два параллельных start — успешен ровно один, ▶ на доске один', async (t) => {
  const dir = project(t);
  const [a, b] = await Promise.all([
    runAsync('scripts/status-mark.mjs', ['start', '0.1'], { cwd: dir }),
    runAsync('scripts/status-mark.mjs', ['start', '0.2'], { cwd: dir }),
  ]);
  assert.equal([a.code, b.code].filter((c) => c === 0).length, 1, `${a.out}\n${b.out}`);
  const running = board(dir).split(/\r?\n/).filter((l) => /^\|\s*\d+\.\d+\S*\s*\|[^|]*\|\s*▶\s*\|/.test(l));
  assert.equal(running.length, 1);
  assert.ok(!fs.existsSync(path.join(dir, '00-status.md.lock')), 'блокировка снята');
});

// ---- возобновление по git log ----------------------------------------------

function phase4(t) {
  const dir = project(t);
  gitInit(dir);
  commitAll(dir, 'chore: старт');
  git(dir, 'checkout', '-q', '-b', 'zadacha-1');
  assert.equal(mark(dir, 'start', '4.1').code, 0);
  return dir;
}

test('resume: нет коммитов задачи → начать 4.1', (t) => {
  const dir = phase4(t);
  const r = mark(dir, 'resume');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /4\.1/);
});

test('resume: на main — 4.1, даже если в истории main есть коммиты прошлой задачи', (t) => {
  const dir = project(t);
  gitInit(dir);
  writeFiles(dir, { 'backend/a.go': 'package a\n' });
  commitAll(dir, 'feat: задача 1 код');
  assert.equal(mark(dir, 'start', '4.1', '--task', '2').code, 0);
  const r = mark(dir, 'resume');
  assert.match(r.out, /4\.1/);
  assert.doesNotMatch(r.out, /4\.3/);
});

test('resume: ветка задачи 2 без своих коммитов → 4.1 (коммиты задачи 1 в main не в счёт)', (t) => {
  const dir = project(t);
  gitInit(dir);
  writeFiles(dir, { 'backend/a_test.go': 'package a\n' });
  commitAll(dir, 'test: задача 1 красные');
  writeFiles(dir, { 'backend/a.go': 'package a\n' });
  commitAll(dir, 'feat: задача 1 код');
  git(dir, 'checkout', '-q', '-b', 'zadacha-2');
  assert.equal(mark(dir, 'start', '4.1', '--task', '2').code, 0);
  const r = mark(dir, 'resume');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /коммитов задачи нет[^\n]*4\.1/);
});

test('resume: последний коммит «test: … красные» → идти к 4.2', (t) => {
  const dir = phase4(t);
  writeFiles(dir, { 'backend/internal/todo/list_test.go': 'package todo\n' });
  commitAll(dir, 'test: список дел красные');
  const r = mark(dir, 'resume');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /4\.2/);
});

test('resume: последний коммит «feat: … код» → ah-check, шаг 4.3', (t) => {
  const dir = phase4(t);
  writeFiles(dir, { 'backend/internal/todo/list_test.go': 'package todo\n' });
  commitAll(dir, 'test: список дел красные');
  writeFiles(dir, { 'backend/internal/todo/list.go': 'package todo\n' });
  commitAll(dir, 'feat: список дел код');
  const r = mark(dir, 'resume');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /4\.3/);
  assert.match(r.out, /ah-check/);
});

test('resume: ✅ без артефакта на диске — строка возвращается в ▶ и об этом сказано', (t) => {
  const dir = project(t);
  writeFiles(dir, { 'docs/05-kontekst.md': '# Контекст\n' });
  mark(dir, 'start', '1.1');
  assert.equal(mark(dir, 'done', '1.1', '--proof', 'docs/05-kontekst.md').code, 0);
  fs.rmSync(path.join(dir, 'docs', '05-kontekst.md'));
  const r = mark(dir, 'resume');
  assert.match(r.out, /1\.1/);
  assert.equal(status(dir, '1.1').status, '▶');
});

test('⏭ → ▶ без --reason — ошибка, строка остаётся ⏭', (t) => {
  const dir = project(t);
  assert.equal(mark(dir, 'skip', '0.2б', '--reason', 'PATH не менялся', '--by', 'агент').code, 0);
  const r = mark(dir, 'start', '0.2б');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /причин/);
  assert.equal(status(dir, '0.2б').status, '⏭');
});

test('⏭ → ▶ с --reason: строка переоткрыта, причина в доске и журнале, из «Пропущено» убрана', (t) => {
  const dir = project(t);
  mark(dir, 'skip', '0.2б', '--reason', 'PATH не менялся', '--by', 'агент');
  const r = mark(dir, 'start', '0.2б', '--reason', 'PEREHOD: к живым');
  assert.equal(r.code, 0, r.out);
  const row = status(dir, '0.2б');
  assert.equal(row.status, '▶');
  assert.match(row.proof, /переоткрыт: PEREHOD: к живым/);
  const text = board(dir);
  const skipped = text.slice(text.indexOf('## Пропущено'), text.indexOf('## Застряли'));
  assert.doesNotMatch(skipped, /0\.2б/);
  assert.match(readText(path.join(dir, 'docs', 'run-log.md')), /PEREHOD: к живым/);
});

test('⏭ по манифесту (kit: mvp → 1.3) переоткрывается с причиной', (t) => {
  const dir = project(t);
  assert.equal(mark(dir, 'apply-manifest').code, 0);
  assert.equal(status(dir, '1.3').status, '⏭');
  const r = mark(dir, 'start', '1.3', '--reason', 'набор стал full');
  assert.equal(r.code, 0, r.out);
  assert.equal(status(dir, '1.3').status, '▶');
});

test('apply-manifest без доски: 00-status.md создаётся из образца, ➖ проставлены, без «восстановлена»', (t) => {
  const dir = makeProject(t);
  writeFiles(dir, { '.harness/templates/docs/00-status.md': readText(TEMPLATE) });
  assert.ok(!fs.existsSync(path.join(dir, '00-status.md')));
  const r = mark(dir, 'apply-manifest');
  assert.equal(r.code, 0, r.out);
  assert.ok(fs.existsSync(path.join(dir, '00-status.md')), 'доска не создана');
  assert.match(board(dir).split(/\r?\n/)[0], /^# Напоминалка\s*$/);
  assert.equal(status(dir, '2.1').status, '➖');
  assert.equal(status(dir, '0.1').status, '☐');
  assert.doesNotMatch(board(dir), /восстановлена/);
});

const hostCells = (dir, step) => {
  const text = board(dir);
  const sec = text.slice(text.indexOf('## Фаза 7: сервер'));
  const line = sec.split(/\r?\n/).find((l) => l.startsWith(`| ${step} |`));
  const c = line.split('|').map((x) => x.trim());
  return { test: c[3], prod: c[4] };
};

test('na --host test: ➖ только в колонке тестового хоста, основная строка не тронута', (t) => {
  const dir = project(t);
  const r = mark(dir, 'na', '7.1', '--host', 'test', '--reason', 'второго адреса нет');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(hostCells(dir, '7.1'), { test: '➖', prod: '☐' });
  assert.equal(status(dir, '7.1').status, '☐');
  assert.match(mark(dir, 'na', '7.1', '--host', 'test', '--reason', 'второго адреса нет').out, /без изменений/);
});

test('skip --host prod: ⏭ в колонке боевого хоста и строка в «Пропущено»; не фаза 7 — отказ', (t) => {
  const dir = project(t);
  const r = mark(dir, 'skip', '7.3', '--host', 'prod', '--reason', 'приёмка на тестовом', '--by', 'вайбкодер');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(hostCells(dir, '7.3'), { test: '☐', prod: '⏭' });
  assert.equal(status(dir, '7.3').status, '☐');
  assert.match(board(dir), /\| 7\.3 \(боевой\) \| приёмка на тестовом \| вайбкодер \|/);
  const bad = mark(dir, 'na', '1.1', '--host', 'test', '--reason', 'x');
  assert.notEqual(bad.code, 0);
});

// ---- фаза 4: строки общие на все задачи -------------------------------------

function passTask(dir, n) {
  for (const step of ['4.1', '4.2', '4.3', '4.4', '4.5', '4.6', '4.7']) {
    const s = mark(dir, 'start', step, '--task', String(n));
    assert.equal(s.code, 0, `задача ${n}, start ${step}: ${s.out}`);
    assert.equal(status(dir, step).status, '▶');
    if (step === '4.6') assert.equal(mark(dir, 'task', String(n), '--status', '✅').code, 0);
    const d = mark(dir, 'done', step, '--task', String(n), '--proof', `факт ${n}/${step}`);
    assert.equal(d.code, 0, `задача ${n}, done ${step}: ${d.out}`);
    assert.equal(status(dir, step).status, '✅');
  }
}

/** Фазы 0–3 закрыты: доска стоит перед кодом. */
function beforeCode(t) {
  const dir = project(t);
  const text = board(dir).split('\n').map((l) => l.replace(/^\| ([0-3]\.\d+\S*) \| ([^|]+) \| ☐ \| \|$/, '| $1 | $2 | ➖ | тест |')).join('\n');
  fs.writeFileSync(path.join(dir, '00-status.md'), text);
  return dir;
}

test('фаза 4: две задачи подряд проходят 4.1–4.7; resume после первой ведёт на 4.1 второй', (t) => {
  const dir = beforeCode(t);
  assert.equal(mark(dir, 'task', '1', '--what', 'список дел', '--side', 'back').code, 0);
  assert.equal(mark(dir, 'task', '2', '--what', 'напоминания', '--side', 'back').code, 0);
  passTask(dir, 1);
  const r = mark(dir, 'resume');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /4\.1[^\n]*задачи 2/);
  const s = mark(dir, 'start', '4.1', '--task', '2');
  assert.equal(s.code, 0, s.out);
  for (const step of ['4.2', '4.3', '4.4', '4.5', '4.6', '4.7']) assert.equal(status(dir, step).status, '☐', `${step} не сброшен`);
  assert.match(status(dir, '4.1').proof, /^задача 2/);
  assert.equal(mark(dir, 'done', '4.1', '--task', '2', '--proof', 'факт 2/4.1').code, 0);
  for (const step of ['4.2', '4.3', '4.4', '4.5', '4.6', '4.7']) {
    assert.equal(mark(dir, 'start', step, '--task', '2').code, 0, step);
    if (step === '4.6') mark(dir, 'task', '2', '--status', '✅');
    assert.equal(mark(dir, 'done', step, '--task', '2', '--proof', `факт 2/${step}`).code, 0, step);
  }
  assert.match(status(dir, '4.7').proof, /задача 2: факт 2\/4\.7/);
  assert.match(mark(dir, 'resume').out, /Ближайший: 5\.1/);
});

test('фаза 4: одна строка ▶ на доске и с --task (вторая задача при идущей первой — отказ)', (t) => {
  const dir = project(t);
  assert.equal(mark(dir, 'start', '4.3', '--task', '1').code, 0);
  const r = mark(dir, 'start', '4.1', '--task', '2');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /уже идёт шаг 4\.3/);
});

test('✅ → ▶ в 3.x–5.x: без --reason отказ, с --reason — возврат с причиной в доске и журнале', (t) => {
  const dir = project(t);
  writeFiles(dir, { 'docs/50-e2e.md': '# Сквозные\n' });
  mark(dir, 'start', '5.1');
  assert.equal(mark(dir, 'done', '5.1', '--proof', 'go test ./e2e ok').code, 0);
  const no = mark(dir, 'start', '5.1');
  assert.notEqual(no.code, 0);
  assert.match(no.out, /--reason/);
  assert.equal(status(dir, '5.1').status, '✅');
  const yes = mark(dir, 'start', '5.1', '--reason', 'круг 5.4: правка входа');
  assert.equal(yes.code, 0, yes.out);
  assert.equal(status(dir, '5.1').status, '▶');
  assert.match(status(dir, '5.1').proof, /круг 5\.4: правка входа/);
  assert.match(readText(path.join(dir, 'docs', 'run-log.md')), /круг 5\.4: правка входа/);
});

test('до apply-manifest доски нет: start отказывает «сначала apply-manifest», без «восстановлена»', (t) => {
  const dir = makeProject(t);
  writeFiles(dir, { '.harness/templates/docs/00-status.md': readText(TEMPLATE) });
  const r = mark(dir, 'start', '0.1');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /сначала[^\n]*apply-manifest/);
  assert.ok(!fs.existsSync(path.join(dir, '00-status.md')));
});

test('потерянная доска (журнал есть) восстанавливается по диску', (t) => {
  const dir = makeProject(t);
  writeFiles(dir, { '.harness/templates/docs/00-status.md': readText(TEMPLATE), 'docs/run-log.md': '# Журнал\n' });
  const r = mark(dir, 'start', '0.1');
  assert.equal(r.code, 0, r.out);
  assert.match(board(dir), /восстановлена/);
});

test('«Передача» стирается на start шага, которого в ней нет; на шаге из передачи — остаётся', (t) => {
  const dir = project(t);
  mark(dir, 'start', '3.1');
  assert.equal(mark(dir, 'handoff', '--stopped', 'шаг 3.1, общее ТЗ наполовину', '--next', 'дописать 3.1').code, 0);
  assert.match(board(dir), /## Передача/);
  writeFiles(dir, { 'docs/30-tz-obshchee.md': '# ТЗ\n' });
  assert.equal(mark(dir, 'done', '3.1', '--proof', 'docs/30-tz-obshchee.md').code, 0);
  assert.match(board(dir), /## Передача/, 'шаг 3.1 назван в передаче — она ещё нужна');
  const r = mark(dir, 'start', '3.2');
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(board(dir), /## Передача/);
  assert.match(r.out, /передача стёрта/);
});

test('версия харнесса: done 8.4 обновляет шапку из KIT_VERSION, resume больше не предлагает 8.4', (t) => {
  const dir = project(t);
  const kit = readText(path.join(ROOT, 'KIT_VERSION')).trim();
  mark(dir, 'start', '0.1');
  fs.writeFileSync(path.join(dir, '00-status.md'), board(dir).replace(/(\*\*Версия харнесса:\*\*) .*/, '$1 0.0.1'));
  mark(dir, 'done', '0.1', '--proof', 'git 2.45');
  assert.match(board(dir), /\*\*Версия харнесса:\*\* 0\.0\.1/, 'обычная запись версию не трогает');
  assert.match(mark(dir, 'resume').out, /8\.4/);
  assert.equal(mark(dir, 'start', '8.4').code, 0);
  assert.equal(mark(dir, 'done', '8.4', '--proof', `харнесс ${kit}`).code, 0);
  assert.match(board(dir), new RegExp(`\\*\\*Версия харнесса:\\*\\* ${kit.replace(/\./g, '\\.')}`));
  assert.doesNotMatch(mark(dir, 'resume').out, /шаг 8\.4/);
});

test('apply-manifest обновляет версию харнесса в шапке', (t) => {
  const dir = project(t);
  const kit = readText(path.join(ROOT, 'KIT_VERSION')).trim();
  mark(dir, 'apply-manifest');
  fs.writeFileSync(path.join(dir, '00-status.md'), board(dir).replace(/(\*\*Версия харнесса:\*\*) .*/, '$1 0.0.1'));
  const r = mark(dir, 'apply-manifest');
  assert.equal(r.code, 0, r.out);
  assert.ok(board(dir).includes(`**Версия харнесса:** ${kit}`), board(dir).slice(0, 400));
});

test('status-print: после закрытой задачи 1 «Дальше» — 4.1 незакрытой задачи 2', (t) => {
  const dir = beforeCode(t);
  mark(dir, 'task', '1', '--what', 'список дел');
  mark(dir, 'task', '2', '--what', 'напоминания');
  passTask(dir, 1);
  const r = run('scripts/status-print.mjs', [], { cwd: dir });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Дальше: 4\.1[^\n]*задача 2/);
});

test('apply-manifest при kit: mvp и экране — 5.3, 5.3а, 5.3б ⏭ с причиной «MVP»', (t) => {
  const yaml = readText(path.join(ROOT, 'tests', 'manifest', 'fixtures', 'valid-templates-admin-accounts.yaml'));
  const dir = makeProject(t, { '.harness/templates/docs/00-status.md': readText(TEMPLATE) }, yaml);
  assert.equal(mark(dir, 'apply-manifest').code, 0);
  for (const step of ['5.3', '5.3а', '5.3б']) {
    assert.equal(status(dir, step).status, '⏭', step);
    assert.match(status(dir, step).proof, /MVP/);
  }
});

// ---- круг 5.4, возвраты в 1.x/2.x/6.x/7.x, два хоста фазы 7, закрытие задачи на 4.7 -------------

/** Фазы 0–3 закрыты, задача 1 прошла, 5.1–5.2 ✅, 5.3* ➖ (экрана нет): доска на круге исправлений. */
function atFixRound(t) {
  const dir = beforeCode(t);
  mark(dir, 'task', '1', '--what', 'список дел');
  passTask(dir, 1);
  const text = board(dir).split('\n').map((l) => l
    .replace(/^\| (5\.[12]) \| ([^|]+) \| ☐ \| \|$/, '| $1 | $2 | ✅ | тест |')
    .replace(/^\| (5\.3\S*) \| ([^|]+) \| ☐ \| \|$/, '| $1 | $2 | ➖ | экрана нет |')).join('\n');
  fs.writeFileSync(path.join(dir, '00-status.md'), text);
  writeFiles(dir, { 'docs/50-e2e.md': '# Сквозные\n', 'docs/55-security.md': '# Безопасность\n' });
  return dir;
}

test('круг 5.4: после последней задачи круга resume и status-print ведут на перепроверку, потом на закрытие 5.4', (t) => {
  const dir = atFixRound(t);
  assert.equal(mark(dir, 'start', '5.4').code, 0);
  const w = mark(dir, 'wait', '5.4', '--note', 'круг 1: задача 2');
  assert.equal(w.code, 0, w.out);
  mark(dir, 'task', '2', '--what', 'правка входа');
  assert.match(mark(dir, 'resume').out, /4\.1[^\n]*задачи 2/);
  passTask(dir, 2);
  const r = mark(dir, 'resume');
  assert.match(r.out, /перепроверк[^\n]*start 5\.1 --reason/);
  assert.doesNotMatch(r.out, /Ближайший: 5\.5/);
  assert.match(run('scripts/status-print.mjs', [], { cwd: dir }).out, /Дальше: 5\.1[^\n]*перепроверк/);
  const s = mark(dir, 'start', '5.1', '--reason', 'круг 5.4, 1: перепроверка');
  assert.equal(s.code, 0, s.out);
  assert.equal(mark(dir, 'done', '5.1', '--proof', 'go test ./e2e ok').code, 0);
  const after = mark(dir, 'resume');
  assert.match(after.out, /done 5\.4/);
  assert.doesNotMatch(after.out, /start 5\.1 --reason/);
  assert.equal(mark(dir, 'done', '5.4', '--proof', 'круг 1: перепроверка зелёная').code, 0);
  assert.match(mark(dir, 'resume').out, /Ближайший: 5\.5/);
});

test('круг 5.4 при 5.3 ✅: возврат в 5.1 не отмечает перепроверку — resume по-прежнему ведёт на 5.3', (t) => {
  const dir = atFixRound(t);
  const text = board(dir).replace(/^\| 5\.3 \| ([^|]+) \| ➖ \| экрана нет \|$/m, '| 5.3 | $1 | ✅ | docs/50-qa-report.md |');
  fs.writeFileSync(path.join(dir, '00-status.md'), text);
  writeFiles(dir, { 'docs/50-qa-report.md': '# QA\n' });
  mark(dir, 'start', '5.4');
  assert.equal(mark(dir, 'wait', '5.4', '--note', 'круг 1: задача 2').code, 0);
  mark(dir, 'task', '2', '--what', 'правка входа');
  passTask(dir, 2);
  assert.match(mark(dir, 'resume').out, /перепроверк[^\n]*start 5\.3 --reason/);
  assert.equal(mark(dir, 'start', '5.1', '--reason', 'круг 5.4, 1: сквозные').code, 0);
  assert.equal(mark(dir, 'done', '5.1', '--proof', 'go test ./e2e ok').code, 0);
  const r = mark(dir, 'resume');
  assert.match(r.out, /перепроверк[^\n]*start 5\.3 --reason/, r.out);
  assert.doesNotMatch(r.out, /done 5\.4/);
  assert.equal(mark(dir, 'start', '5.3', '--reason', 'круг 5.4, 1: перепроверка').code, 0);
  assert.equal(mark(dir, 'done', '5.3', '--proof', 'docs/50-qa-report.md').code, 0);
  assert.match(mark(dir, 'resume').out, /done 5\.4/);
});

test('передача: диапазон «4.1–4.7» раскрывается — start 4.2 её не стирает', (t) => {
  const dir = atFixRound(t);
  mark(dir, 'start', '5.4');
  mark(dir, 'wait', '5.4', '--note', 'круг 1: задача 2');
  mark(dir, 'task', '2', '--what', 'правка входа');
  assert.equal(mark(dir, 'handoff', '--stopped', 'круг 5.4', '--next', 'задача 2 по 4.1–4.7, потом start 5.1 --reason').code, 0);
  assert.equal(mark(dir, 'start', '4.1', '--task', '2').code, 0);
  assert.equal(mark(dir, 'done', '4.1', '--task', '2', '--proof', 'красные').code, 0);
  const r = mark(dir, 'start', '4.2', '--task', '2');
  assert.equal(r.code, 0, r.out);
  assert.match(board(dir), /## Передача/, 'шаг 4.2 входит в диапазон 4.1–4.7');
});

test('✅ → ▶ в 1.x, 2.x, 6.x, 7.x (08-lifecycle): без --reason отказ, с --reason — возврат', (t) => {
  const dir = project(t);
  writeFiles(dir, { 'docs/10-biznes-tz.md': '# ТЗ\n', 'docs/60-itogi.md': '# Итоги\n' });
  for (const step of ['1.2', '6.3']) {
    mark(dir, 'start', step);
    assert.equal(mark(dir, 'done', step, '--proof', 'факт').code, 0, step);
    assert.notEqual(mark(dir, 'start', step).code, 0, `${step} без причины`);
    const r = mark(dir, 'start', step, '--reason', '8.1: новое поведение');
    assert.equal(r.code, 0, `${step}: ${r.out}`);
    assert.equal(status(dir, step).status, '▶');
    assert.equal(mark(dir, 'done', step, '--proof', 'факт 2').code, 0);
  }
  assert.notEqual((mark(dir, 'start', '0.1'), mark(dir, 'done', '0.1', '--proof', 'git'), mark(dir, 'start', '0.1', '--reason', 'x')).code, 0, '0.x не возвращается');
});

/** Хост проходит 7.1–7.6. */
function passHost(dir, host) {
  for (const step of ['7.1', '7.2', '7.3', '7.4', '7.5', '7.6']) {
    const s = mark(dir, 'start', step, '--host', host);
    assert.equal(s.code, 0, `${host} start ${step}: ${s.out}`);
    const d = mark(dir, 'done', step, '--host', host, '--proof', `${host} ${step}`);
    assert.equal(d.code, 0, `${host} done ${step}: ${d.out}`);
    assert.equal(hostCells(dir, step)[host], '✅', `${host} ${step}`);
  }
}

test('фаза 7: тестовый хост закрыт → боевой проходит 7.1–7.6 по своей колонке', (t) => {
  const dir = project(t);
  writeFiles(dir, { 'docs/RUNBOOK.md': '# RUNBOOK\n' });
  passHost(dir, 'test');
  assert.deepEqual(hostCells(dir, '7.1'), { test: '✅', prod: '☐' });
  passHost(dir, 'prod');
  for (const step of ['7.1', '7.6']) {
    assert.deepEqual(hostCells(dir, step), { test: '✅', prod: '✅' });
    assert.equal(status(dir, step).status, '✅');
  }
});

test('фаза 7: start 7.4 --host test после ✅ — только с --reason (изменение 8.1)', (t) => {
  const dir = project(t);
  writeFiles(dir, { 'docs/RUNBOOK.md': '# RUNBOOK\n' });
  passHost(dir, 'test');
  const no = mark(dir, 'start', '7.4', '--host', 'test');
  assert.notEqual(no.code, 0);
  assert.match(no.out, /--reason/);
  const yes = mark(dir, 'start', '7.4', '--host', 'test', '--reason', '8.1: правка входа');
  assert.equal(yes.code, 0, yes.out);
  assert.equal(hostCells(dir, '7.4').test, '▶');
  assert.equal(status(dir, '7.4').status, '▶');
});

test('задача: done 4.6 не перетирает явный ✅; done 4.7 без --task и skip 4.7 закрывают задачу строки', (t) => {
  const dir = beforeCode(t);
  mark(dir, 'task', '1', '--what', 'список дел');
  mark(dir, 'task', '2', '--what', 'напоминания');
  for (const step of ['4.1', '4.2', '4.3', '4.4', '4.5', '4.6']) {
    assert.equal(mark(dir, 'start', step, '--task', '1').code, 0, step);
    if (step === '4.6') mark(dir, 'task', '1', '--status', '✅');
    assert.equal(mark(dir, 'done', step, '--task', '1', '--proof', `факт 1/${step}`).code, 0, step);
  }
  assert.match(board(dir), /^\| 1 \| список дел \| [^|]* \| ✅ \|/m, 'явный ✅ задачи 1 перетёрт done 4.6');
  for (const step of ['4.1', '4.2', '4.3', '4.4', '4.5', '4.6']) {
    assert.equal(mark(dir, 'start', step, '--task', '2').code, 0, step);
    assert.equal(mark(dir, 'done', step, '--task', '2', '--proof', `факт 2/${step}`).code, 0, step);
  }
  assert.equal(mark(dir, 'start', '4.7').code, 0);
  assert.equal(mark(dir, 'skip', '4.7', '--reason', 'PR не нужен', '--by', 'вайбкодер').code, 0);
  assert.match(board(dir), /^\| 2 \| напоминания \| [^|]* \| ✅[^|]* \|/m, 'skip 4.7 не закрыл задачу 2');
  assert.match(mark(dir, 'resume').out, /Ближайший: 5\.1/);
});

test('задача: done 4.7 без --task закрывает задачу строки', (t) => {
  const dir = beforeCode(t);
  mark(dir, 'task', '1', '--what', 'список дел');
  for (const step of ['4.1', '4.2', '4.3', '4.4', '4.5', '4.6']) {
    mark(dir, 'start', step, '--task', '1');
    mark(dir, 'done', step, '--task', '1', '--proof', `факт 1/${step}`);
  }
  assert.equal(mark(dir, 'start', '4.7').code, 0);
  assert.equal(mark(dir, 'done', '4.7', '--proof', 'PR 12, CI зелёный').code, 0);
  assert.match(board(dir), /^\| 1 \| список дел \| [^|]* \| ✅ 4\.7 \|/m);
  assert.match(status(dir, '4.7').proof, /^задача 1: PR 12/);
});

test('задача: 4.7 ⏸ прошлой задачи сбрасывается вместе с её строками', (t) => {
  const dir = beforeCode(t);
  mark(dir, 'task', '1', '--what', 'список дел');
  mark(dir, 'task', '2', '--what', 'напоминания');
  for (const step of ['4.1', '4.2', '4.3', '4.4', '4.5', '4.6']) {
    mark(dir, 'start', step, '--task', '1');
    if (step === '4.6') mark(dir, 'task', '1', '--status', '✅');
    mark(dir, 'done', step, '--task', '1', '--proof', `факт 1/${step}`);
  }
  assert.equal(mark(dir, 'start', '4.7', '--task', '1').code, 0);
  assert.equal(mark(dir, 'wait', '4.7', '--note', 'CI').code, 0);
  const r = mark(dir, 'start', '4.1', '--task', '2');
  assert.equal(r.code, 0, r.out);
  assert.equal(status(dir, '4.7').status, '☐');
});

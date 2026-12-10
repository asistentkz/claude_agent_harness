#!/usr/bin/env node
// Единственный писатель доски 00-status.md (docs/arch/board.md §7–§9).
//   start   <шаг> [--task N] [--host test|prod] [--after-human "что решил человек"] [--reason "…" — обязательно для ⏭ → ▶ и ✅ → ▶ в 1.x–7.x]
//   done    <шаг> --proof "<факт>" [--task N] [--host …]   (с --host переходы идут по колонке хоста фазы 7)
//   wait    <шаг> [--note "кого ждём"] [--host …]
//   stuck   <шаг> --note "что не выходит"
//   skip    <шаг> --reason "…" --by "кто решил" [--host test|prod]   (с --host — только колонка хоста фазы 7)
//   na      <шаг> --reason "…" [--host test|prod]
//   handoff --stopped "…" --next "…" [--unmarked "…"]   |  handoff --clear
//   task    <N> --what "…" --side back|front --status … --test … --review … --pr …
//   apply-manifest                                       (нет доски — создаёт её из образца)
//   resume
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { opt, positionals } from './lib/cli.mjs';
import { ensureDeps } from './lib/deps.mjs';
import { HARNESS_ROOT, findProjectRoot, kitVersion, loadManifest } from './lib/project.mjs';
import { writeAtomic } from './lib/fsx.mjs';
import { git, mergeBase } from './lib/git.mjs';
import {
  BOARD, ICONS, PHASE4, RECHECK_MARK, ROUND_RE, appendRow, recheckStep, boardRows, findRow, handoffText, headerLines, headerValue, isPhase4,
  joinLines, makeRow, nextStep, ownerOf, replaceHeader, rowCells, setHandoff, setRow, shortDate, splitLines, stamp, stripOwner,
  taskClosed, withOwner,
} from './lib/board.mjs';
import { artifactExists, artifactsForStep } from './lib/artifacts.mjs';
import { evaluate } from './lib/expr.mjs';
import { appendRunLog } from './run-log.mjs';

const VALUED = ['--task', '--host', '--proof', '--note', '--reason', '--by', '--stopped', '--next', '--unmarked', '--what', '--side', '--status', '--test', '--review', '--pr', '--after-human'];
const argv = process.argv.slice(2);
const [cmd, arg] = positionals(argv, VALUED);
const o = (name) => opt(argv, name);
const now = new Date();

class Refuse extends Error {}
const refuse = (msg) => { throw new Refuse(msg); };

const root = findProjectRoot();
if (!root) {
  console.error('Не нашёл project.yaml со строкой «harness: agent-harness» — запусти из папки проекта.');
  process.exit(1);
}
await ensureDeps(['yaml']);
const manifest = await loadManifest(root);
const boardFile = join(root, BOARD);
const lockFile = `${boardFile}.lock`;

// ---- блокировка ------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function lock() {
  for (let i = 0; i < 200; i += 1) {
    try {
      closeSync(openSync(lockFile, 'wx'));
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - statSync(lockFile).mtimeMs > 60_000) rmSync(lockFile, { force: true });
      } catch { /* блокировку уже сняли */ }
      await sleep(25 + Math.random() * 25);
    }
  }
  refuse('доска занята другим вызовом status-mark дольше 5 секунд — повтори команду');
}

const unlock = () => rmSync(lockFile, { force: true });

// ---- условия манифеста (board.md §4) ------------------------------------

const NA_RULES = [
  { when: 'frontend.kind == none', steps: ['2.1', '2.2', '2.3', '2.4', '2.5', '2.6', '2.7', '2.8', '2.9', '3.5', '3.6', '5.3', '5.3а', '5.3б'], reason: 'экрана нет (frontend.kind: none)' },
  { when: 'scope == zadacha', steps: ['3.3', '3.4', '3.5', '3.6'], reason: 'объём zadacha: задачи берутся из общего ТЗ' },
  { when: 'kit == mvp', steps: ['3.3', '3.4', '3.5', '3.6'], reason: 'набор mvp: задачи берутся из общего ТЗ' },
  { when: 'hosting.kind == local-demo', steps: ['7.0', '7.1', '7.2', '7.3', '7.4', '7.5', '7.6'], reason: 'хостинг local-demo: сервера нет' },
];
const SKIP_RULES = [
  { when: 'kit == mvp', steps: ['1.3', '5.6'], reason: 'набор mvp' },
  { when: 'kit == mvp', steps: ['5.3', '5.3а', '5.3б'], reason: 'MVP: на демо смотрит заказчик' },
  { when: 'acceptor.self', steps: ['5.6'], reason: 'приёмщик = автор' },
];
const AUTO = 'по манифесту: ';

// ---- доска ----------------------------------------------------------------

function templateText() {
  for (const f of [join(root, '.harness', 'templates', 'docs', BOARD), join(HARNESS_ROOT, 'templates', 'docs', BOARD)]) {
    if (existsSync(f)) return readFileSync(f, 'utf8');
  }
  refuse('нет образца доски templates/docs/00-status.md — переустанови харнесс (sync-to-project)');
  return '';
}

let restored = false;
function readBoard() {
  if (existsSync(boardFile)) return splitLines(readFileSync(boardFile, 'utf8'));
  // доски не было никогда (журнала тоже нет) — её создаёт только apply-manifest на шаге 0.2; потерянную — восстанавливаем (§9)
  if (cmd !== 'apply-manifest' && !existsSync(join(root, 'docs', 'run-log.md'))) {
    refuse('доски 00-status.md ещё нет — сначала node .harness/scripts/status-mark.mjs apply-manifest (шаг 0.2), потом отмечай шаги');
  }
  restored = true;
  return splitLines(templateText());
}

const isPath = (s) => !/\s/.test(s) && !/^[a-z]+:\/\//i.test(s) && (/[\\/]/.test(s) || /\.[A-Za-z][A-Za-z0-9]{0,5}$/.test(s));

function rowOf(lines, step) {
  const row = boardRows(lines).find((r) => r.step === step);
  if (!row) refuse(`на доске нет шага ${step} (шаги — templates/docs/00-status.md)`);
  return row;
}

function attempts(lines, step) {
  const i = findRow(lines, 'Застряли', step);
  return i === -1 ? 0 : Number(rowCells(lines[i])[2]) || 0;
}

function applyManifest(lines) {
  const changed = [];
  const want = new Map();
  for (const r of NA_RULES) if (evaluate(r.when, manifest)) for (const s of r.steps) if (!want.has(s)) want.set(s, { icon: ICONS.na, reason: r.reason });
  for (const r of SKIP_RULES) if (evaluate(r.when, manifest)) for (const s of r.steps) if (!want.has(s)) want.set(s, { icon: ICONS.skip, reason: r.reason });
  for (const row of boardRows(lines)) {
    const w = want.get(row.step);
    const auto = row.proof.startsWith(AUTO);
    if (w && row.status === ICONS.todo) {
      setRow(lines, row, w.icon, `${AUTO}${w.reason}`);
      if (w.icon === ICONS.skip && findRow(lines, 'Пропущено', row.step) === -1) appendRow(lines, 'Пропущено', [row.step, w.reason, 'манифест', shortDate(now)]);
      changed.push(row.step);
    } else if (!w && auto && (row.status === ICONS.na || row.status === ICONS.skip)) {
      setRow(lines, row, ICONS.todo, '');
      changed.push(row.step);
    }
  }
  const local = evaluate('hosting.kind == local-demo', manifest);
  const r7 = lines.findIndex((l) => l.trim() === '## Фаза 7: сервер');
  if (r7 !== -1) {
    for (let i = r7 + 1; i < lines.length && !/^##\s/.test(lines[i]); i += 1) {
      const c = rowCells(lines[i]);
      if (!c || !/^7\.\d/.test(c[0])) continue;
      const next = c.map((v, k) => (k < 2 ? v : local && v === ICONS.todo ? ICONS.na : !local && v === ICONS.na ? ICONS.todo : v));
      lines[i] = makeRow(next);
    }
  }
  return changed;
}

/** Восстановление по образцу и диску (board.md §9). */
function restoreFromDisk(lines) {
  for (const row of boardRows(lines)) {
    const arts = artifactsForStep(row.step, manifest).filter((a) => a.key !== 'status' && a.key !== 'tasks_table' && a.key !== 'manifest');
    if (arts.length && arts.every((a) => artifactExists(root, a))) {
      setRow(lines, row, ICONS.done, `найден ${arts[0].path}, восстановлено`);
    }
  }
  applyManifest(lines);
  setHandoff(lines, ['Доска восстановлена по образцу и диску — покажи человеку перед продолжением', `Когда: ${stamp(now)}`]);
}

function hostCell(lines, step, host, icon) {
  const idx = lines.findIndex((l) => l.trim() === '## Фаза 7: сервер');
  if (idx === -1) return;
  for (let i = idx + 1; i < lines.length && !/^##\s/.test(lines[i]); i += 1) {
    const c = rowCells(lines[i]);
    if (c?.[0] === step) {
      c[host === 'prod' ? 3 : 2] = icon;
      lines[i] = makeRow(c);
    }
  }
}

function hostCellValue(lines, step, host) {
  const idx = lines.findIndex((l) => l.trim() === '## Фаза 7: сервер');
  if (idx === -1) return null;
  for (let i = idx + 1; i < lines.length && !/^##\s/.test(lines[i]); i += 1) {
    const c = rowCells(lines[i]);
    if (c?.[0] === step) return c[host === 'prod' ? 3 : 2] ?? '';
  }
  return null;
}

/** skip/na с --host: только ячейка хоста в таблице фазы 7, основная строка не трогается (board.md §6). */
function hostOnly(lines, step, host, icon, reason, by) {
  const cur = hostCellValue(lines, step, host);
  if (cur === null) refuse(`--host есть только у шагов фазы 7 (в таблице «Фаза 7: сервер» нет ${step})`);
  if (cur === icon) return { nochange: true };
  hostCell(lines, step, host, icon);
  const label = `${step} (${host === 'prod' ? 'боевой' : 'тестовый'})`;
  if (icon === ICONS.skip && findRow(lines, 'Пропущено', label) === -1) appendRow(lines, 'Пропущено', [label, reason, by, shortDate(now)]);
  return { what: `${host}: ${cur || '☐'} → ${icon}`, proof: reason };
}

/** Новая задача фазы 4: строки 4.1–4.7, закрытые (или ⏸) другой задачей, снова ☐ (board.md §7, гарантия 11). */
function resetPhase4(lines, task) {
  const reset = [];
  for (const row of boardRows(lines)) {
    if (!PHASE4.includes(row.step) || ![ICONS.done, ICONS.skip, ICONS.wait].includes(row.status)) continue;
    if (ownerOf(row.proof) === String(task)) continue;
    setRow(lines, row, ICONS.todo, '');
    reset.push(row.step);
  }
  return reset;
}

/** «Передача» стирается, когда агент взялся за шаг, которого в ней нет (board.md §7, гарантия 12). */
function dropStaleHandoff(lines, step) {
  const ho = handoffText(lines);
  if (ho === null) return false;
  const mentioned = new Set(ho.match(/\d+\.\d+[абв]?/g) ?? []);
  // диапазон «4.1–4.7» — все шаги между концами в порядке доски
  const order = boardRows(lines).map((r) => r.step);
  for (const m of ho.matchAll(/(\d+\.\d+[абв]?)\s*[–—-]\s*(\d+\.\d+[абв]?)/g)) {
    const a = order.indexOf(m[1]);
    const b = order.indexOf(m[2]);
    if (a !== -1 && b >= a) for (const s of order.slice(a, b + 1)) mentioned.add(s);
  }
  if (mentioned.has(step)) return false;
  setHandoff(lines, null);
  return true;
}

function taskStatus(lines, task) {
  const i = findRow(lines, 'Задачи фазы 4', String(task));
  return i === -1 ? '' : rowCells(lines[i])[3] ?? '';
}

/** Закрытую задачу («✅», «✅ 4.7», «➖ …») переходы строк не открывают и не перетирают. */
function markTask(lines, task, text) {
  if (task && !taskClosed(taskStatus(lines, task))) setTaskStatus(lines, task, text);
}

/** Задача строки фазы 4: её владелец, иначе владелец ближайшей строки 4.x выше (строки чужих задач уже сброшены). */
function rowTask(lines, row) {
  const own = ownerOf(row.proof);
  if (own) return own;
  const rows = boardRows(lines).filter((r) => PHASE4.includes(r.step) && PHASE4.indexOf(r.step) < PHASE4.indexOf(row.step));
  for (const r of rows.reverse()) if (ownerOf(r.proof)) return ownerOf(r.proof);
  return null;
}

function setTaskStatus(lines, task, text) {
  const i = findRow(lines, 'Задачи фазы 4', String(task));
  if (i === -1) appendRow(lines, 'Задачи фазы 4', [task, '', '', text, '', '', '']);
  else {
    const c = rowCells(lines[i]);
    c[3] = text;
    lines[i] = makeRow(c);
  }
}

// ---- переходы -------------------------------------------------------------

function transition(lines, kind) {
  const step = arg;
  if (!step) refuse(`укажи шаг: status-mark ${kind} <шаг>`);
  let row = rowOf(lines, step);
  let from = row.status;
  const host = o('--host');
  const task = o('--task');
  if (host && !['test', 'prod'].includes(host)) refuse('--host: test или prod');
  // фаза 7: у каждого хоста своя колонка — переход считается от её значения, основная строка идёт следом
  const hostNow = host && !['skip', 'na'].includes(kind) ? hostCellValue(lines, step, host) : null;
  if (hostNow !== null) from = hostNow.startsWith(ICONS.wait) ? ICONS.wait : hostNow || ICONS.todo;
  const same = (icon, proof = row.proof) => from === icon && (proof === row.proof);
  const ownerTask = () => task ?? (isPhase4(step) ? rowTask(lines, row) : null);
  const owned = (proof) => (isPhase4(step) && ownerTask() ? withOwner(ownerTask(), proof) : proof);

  if (kind === 'start') {
    if (from === ICONS.run) return { nochange: true };
    // одна строка ▶ на основной доске; задачи и хосты — свои колонки (гарантия 2)
    const open = boardRows(lines).filter((r) => r.status === ICONS.run && r.step !== step);
    if (open.length) refuse(`уже идёт шаг ${open[0].step} (▶). Один шаг за раз: сначала done, wait или stuck для ${open[0].step}`);
    let reset = [];
    if (task && isPhase4(step) && [ICONS.done, ICONS.skip].includes(from) && ownerOf(row.proof) !== String(task)) {
      reset = resetPhase4(lines, task);
      row = rowOf(lines, step);
      from = row.status;
    }
    const reason = o('--reason')?.trim() || null;
    const back = from === ICONS.done && /^[1-8]\./.test(step);
    if (from === ICONS.done && /^[1-7]\./.test(step) && !reason) {
      refuse(`шаг ${step} закрыт (✅) — вернуться можно только с причиной (изменение 8.1 или круг исправлений 5.4): start ${step} --reason "почему возвращаемся"`);
    }
    const okFrom = [ICONS.todo, ICONS.wait, ICONS.stuck, ICONS.skip].includes(from) || back;
    if (!okFrom) refuse(`недопустимый переход ${from} → ▶ для шага ${step}`);
    const reopen = from === ICONS.skip ? reason : null;
    if (from === ICONS.skip && !reopen) {
      refuse(`шаг ${step} пропущен (⏭) — переоткрыть можно только с причиной: start ${step} --reason "почему возвращаемся"`);
    }
    if (from === ICONS.stuck && attempts(lines, step) >= 3 && !o('--after-human')) {
      refuse(`шаг ${step}: три попытки без результата — спроси человека. Четвёртой попытки без его решения нет (повтор: start ${step} --after-human "что решил человек")`);
    }
    if (from === ICONS.stuck && o('--after-human')) {
      const i = findRow(lines, 'Застряли', step);
      if (i !== -1) lines.splice(i, 1);
    }
    if (reopen) {
      const i = findRow(lines, 'Пропущено', step);
      if (i !== -1) lines.splice(i, 1);
    }
    const prev = stripOwner(row.proof);
    const proof = from === ICONS.done ? `возврат${reason ? ` (${reason})` : ''}: ${prev}` : reopen ? `переоткрыт: ${reopen}` : prev;
    const recheck = recheckStep(boardRows(lines));
    setRow(lines, row, ICONS.run, owned(proof));
    if (host) hostCell(lines, step, host, ICONS.run);
    markTask(lines, ownerTask(), `▶ ${step}`);
    // перепроверка круга 5.4 началась — строка 5.4 (⏸ «круг K») это помнит, resume дальше ведёт на её закрытие
    const r54 = boardRows(lines).find((r) => r.step === '5.4');
    if (step === recheck && from === ICONS.done && r54?.status === ICONS.wait && ROUND_RE.test(r54.proof)
      && !r54.proof.includes(RECHECK_MARK)) {
      setRow(lines, r54, ICONS.wait, `${r54.proof} · ${RECHECK_MARK} (${step})`);
    }
    const resetNote = reset.length ? ` (строки ${reset.join(', ')} прошлой задачи сброшены в ☐)` : '';
    if (reopen) return { what: `${from} → ▶ (переоткрыт)${resetNote}`, proof: reopen };
    if (from === ICONS.done) return { what: `✅ → ▶ (возврат)${resetNote}`, proof: reason ?? '' };
    return { what: `${from} → ▶${resetNote}` };
  }

  if (kind === 'done') {
    const proof = o('--proof');
    if (from === ICONS.done && (!proof || owned(proof) === row.proof)) return { nochange: true };
    if (![ICONS.run, ICONS.wait].includes(from)) refuse(`недопустимый переход ${from} → ✅ для шага ${step}: сначала start ${step}`);
    if (!proof || !proof.trim()) refuse(`done требует --proof "<факт>": файл, ссылка, вывод команды или подпись человека. ✅ без факта не ставится`);
    if (isPath(proof) && !existsSync(join(root, ...proof.split(/[\\/]/)))) refuse(`факт «${proof}» похож на путь, но файла нет`);
    const missing = artifactsForStep(step, manifest).filter((a) => !artifactExists(root, a));
    if (missing.length) refuse(`шаг ${step} закрывается артефактом, а его нет: ${missing.map((a) => `${a.path} (${a.key})`).join(', ')}`);
    setRow(lines, row, ICONS.done, owned(proof));
    if (host) hostCell(lines, step, host, ICONS.done);
    // 4.7 закрывает задачу строки и без --task; явный ✅ задачи не перетирается
    if (task || step === '4.7') markTask(lines, ownerTask(), step === '4.7' ? '✅ 4.7' : `✅ ${step}`);
    return { what: `${from} → ✅`, proof };
  }

  if (kind === 'wait') {
    const note = o('--note') ?? 'человека';
    if (from === ICONS.wait) return { nochange: true };
    if (from !== ICONS.run) refuse(`недопустимый переход ${from} → ⏸ для шага ${step}: ждать можно только идущий шаг`);
    setRow(lines, row, ICONS.wait, owned(`ждём: ${note}, с ${shortDate(now)}`));
    if (host) hostCell(lines, step, host, `⏸ с ${shortDate(now)}`);
    appendRow(lines, 'Ждём', [note, `шаг ${step}`, shortDate(now)]);
    return { what: `${from} → ⏸`, proof: note };
  }

  if (kind === 'stuck') {
    const note = o('--note');
    if (!note) refuse('stuck требует --note "что не выходит"');
    if (from !== ICONS.run) refuse(`недопустимый переход ${from} → ⛔ для шага ${step}`);
    const n = attempts(lines, step) + 1;
    if (n > 3) refuse(`шаг ${step}: четвёртая попытка запрещена — спроси человека`);
    setRow(lines, row, ICONS.stuck, note);
    if (hostNow !== null) hostCell(lines, step, host, ICONS.stuck);
    const i = findRow(lines, 'Застряли', step);
    const cells = [step, note, String(n), shortDate(now)];
    if (i === -1) appendRow(lines, 'Застряли', cells);
    else lines[i] = makeRow(cells);
    return { what: `${from} → ⛔ (попытка ${n})`, proof: note };
  }

  if (kind === 'skip') {
    const reason = o('--reason');
    const by = o('--by');
    if (!reason || !by) refuse('skip требует --reason "почему" и --by "кто решил"');
    if (host) return hostOnly(lines, step, host, ICONS.skip, reason, by);
    if (same(ICONS.skip, owned(`${reason} (решил: ${by})`))) return { nochange: true };
    if (![ICONS.todo, ICONS.run, ICONS.wait].includes(from)) refuse(`недопустимый переход ${from} → ⏭ для шага ${step}`);
    const skipTask = ownerTask();
    setRow(lines, row, ICONS.skip, owned(`${reason} (решил: ${by})`));
    if (step === '4.7') markTask(lines, skipTask, '✅');
    if (findRow(lines, 'Пропущено', step) === -1) appendRow(lines, 'Пропущено', [step, reason, by, shortDate(now)]);
    return { what: `${from} → ⏭`, proof: reason };
  }

  if (kind === 'na') {
    const reason = o('--reason');
    if (!reason) refuse('na требует --reason');
    if (host) return hostOnly(lines, step, host, ICONS.na, reason);
    if (from === ICONS.na) return { nochange: true };
    if (from !== ICONS.todo) refuse(`недопустимый переход ${from} → ➖ для шага ${step}`);
    setRow(lines, row, ICONS.na, reason);
    return { what: `${from} → ➖`, proof: reason };
  }
  refuse(`неизвестная команда ${kind}`);
  return null;
}

function taskCmd(lines) {
  const n = arg;
  if (!n) refuse('укажи номер задачи: status-mark task <N> --what "…"');
  const i = findRow(lines, 'Задачи фазы 4', n);
  const old = i === -1 ? [n, '', '', '', '', '', ''] : rowCells(lines[i]);
  const keys = ['--what', '--side', '--status', '--test', '--review', '--pr'];
  const next = [n, ...keys.map((k, j) => o(k) ?? old[j + 1] ?? '')];
  if (o('--side') && !['back', 'front'].includes(o('--side'))) refuse('--side: back или front');
  if (i !== -1 && next.join('|') === old.join('|')) return { nochange: true };
  if (i === -1) appendRow(lines, 'Задачи фазы 4', next);
  else lines[i] = makeRow(next);
  return { step: `задача ${n}`, what: 'строка задачи', proof: next.slice(1).filter(Boolean).join(' · ') };
}

function handoffCmd(lines) {
  if (argv.includes('--clear')) {
    if (handoffText(lines) === null) return { nochange: true };
    setHandoff(lines, null);
    return { step: '—', what: 'передача стёрта' };
  }
  const stopped = o('--stopped');
  const next = o('--next');
  if (!stopped || !next) refuse('handoff требует --stopped "…" и --next "…"');
  setHandoff(lines, [`Остановился: ${stopped}`, `Сделано и не отмечено: ${o('--unmarked') ?? '—'}`, `Дальше: ${next}`, `Когда: ${stamp(now)}`]);
  return { step: '—', what: 'передача', proof: stopped };
}

// ---- возобновление (board.md §8) ------------------------------------------

function phase4Stage() {
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], root);
  if (branch === null) return { step: '4.1', why: 'git-истории нет — начать с красных тестов (4.1)' };
  if (['main', 'master'].includes(branch)) return { step: '4.1', why: `ты на основной ветке (${branch}) — заведи ветку задачи и начни 4.1: красные тесты` };
  // только коммиты ветки задачи: история прошлых задач в main не в счёт
  const base = mergeBase(root);
  const log = git(['log', '--format=%s', '-n', '30', base ? `${base}..HEAD` : 'HEAD'], root);
  if (log === null) return { step: '4.1', why: 'git-истории нет — начать с красных тестов (4.1)' };
  const last = log.split(/\r?\n/).find((s) => /^(test|feat)(\([^)]*\))?:/.test(s));
  const upstream = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], root);
  if (upstream && last && /^feat/.test(last)) return { step: '4.7', why: `ветка отправлена (${upstream}) — проверить PR и CI (4.7)` };
  if (!last) return { step: '4.1', why: 'коммитов задачи нет — начать 4.1: красные тесты' };
  if (/красн/i.test(last) || /^test/.test(last)) return { step: '4.2', why: `последний коммит «${last}» — прогнать тесты, подтвердить красноту и идти к 4.2` };
  return { step: '4.3', why: `последний коммит «${last}» — код есть: прогнать ah-check (шаг 4.3); красный — вернуться в 4.2` };
}

function resume(lines) {
  const plan = [];
  const ho = handoffText(lines);
  if (ho) plan.push(`Передача (главнее выводов ниже):\n${ho}`);
  if (restored) plan.push('Доски не было — восстановлена по образцу и диску.');
  for (const row of boardRows(lines)) {
    if (row.status !== ICONS.done) continue;
    const missing = artifactsForStep(row.step, manifest).filter((a) => !artifactExists(root, a));
    if (missing.length) {
      setRow(lines, row, ICONS.run, `артефакта нет на диске: ${missing.map((a) => a.path).join(', ')}`);
      plan.push(`Шаг ${row.step} был ✅, но ${missing.map((a) => a.path).join(', ')} на диске нет — строка возвращена в ▶.`);
    }
  }
  for (const row of boardRows(lines)) {
    if (row.status !== ICONS.todo) continue;
    const arts = artifactsForStep(row.step, manifest).filter((a) => !['status', 'manifest', 'tasks_table'].includes(a.key));
    if (arts.length && arts.every((a) => artifactExists(root, a))) plan.push(`Шаг ${row.step}: файл ${arts[0].path} есть, а строка ☐ — закрой: status-mark done ${row.step} --proof ${arts[0].path}`);
  }
  const running = boardRows(lines).filter((r) => r.status === ICONS.run);
  if (running.length > 1) plan.push(`Строк ▶ несколько (${running.map((r) => r.step).join(', ')}) — берётся наименьший номер.`);
  const cur = running[0];
  if (cur && isPhase4(cur.step)) {
    const st = phase4Stage();
    plan.push(`Фаза 4: ${st.why}.`);
  } else if (cur) {
    plan.push(`Оборвались на шаге ${cur.step} «${cur.title}»: частичный артефакт достраивается, а не переписывается.`);
  } else {
    const next = nextStep(lines);
    if (next?.recheck) {
      plan.push(`Идущего шага нет. Круг 5.4 №${next.round}: задачи круга закрыты — перепроверка: start ${next.step} --reason "круг 5.4, ${next.round}: перепроверка" (process/06-qa.md §4).`);
    } else if (next?.closeRound) {
      plan.push(`Идущего шага нет. Круг 5.4 №${next.round}: перепроверка сделана. Зелёная — done 5.4 --proof "круг ${next.round}: перепроверка зелёная"; новые провалы — start 5.4 и wait 5.4 --note "круг ${Number(next.round) + 1}: задачи …" (после третьего круга — stuck 5.4, к человеку).`);
    } else if (next?.task) plan.push(`Идущего шага нет. Ближайший: 4.1 «${next.title}» для задачи ${next.task}${next.taskWhat ? ` «${next.taskWhat}»` : ''} — в таблице «Задачи фазы 4» она не закрыта: start 4.1 --task ${next.task}.`);
    else plan.push(next ? `Идущего шага нет. Ближайший: ${next.step} «${next.title}» (${next.status}).` : 'Все шаги закрыты.');
  }
  const ver = headerValue(lines, 'Версия харнесса');
  const kit = kitVersion();
  if (ver && kit && ver !== '—' && ver !== kit) plan.push(`Версия харнесса на доске ${ver}, установлена ${kit} — шаг 8.4 (обновление харнесса).`);
  plan.push('Дальше — по шагам фазы подряд; остановка только на ⏹, ожидании людей и ⛔.');
  console.log(plan.join('\n'));
  return { step: cur?.step ?? '—', what: 'возобновление' };
}

// ---- main -----------------------------------------------------------------

const COMMANDS = ['start', 'done', 'wait', 'stuck', 'skip', 'na', 'handoff', 'task', 'apply-manifest', 'resume'];
if (!COMMANDS.includes(cmd)) {
  console.error(`Использование: node status-mark.mjs <${COMMANDS.join('|')}> …  (docs/arch/board.md §7)`);
  process.exit(1);
}

let code = 0;
try {
  await lock();
  try {
    const lines = readBoard();
    // apply-manifest на шаге 0.2 создаёт доску из образца; потерянную доску (журнал есть) остальные команды восстанавливают по диску (§9)
    if (restored && cmd !== 'apply-manifest') restoreFromDisk(lines);
    const before = joinLines(lines);
    let res;
    if (cmd === 'apply-manifest') {
      const ch = applyManifest(lines);
      res = restored
        ? { step: ch.join(', ') || '—', what: 'доска создана из образца, apply-manifest' }
        : ch.length ? { step: ch.join(', '), what: 'apply-manifest' } : { step: '—', what: 'apply-manifest: версия харнесса на доске обновлена', nochange: true };
    } else if (cmd === 'handoff') res = handoffCmd(lines);
    else if (cmd === 'task') res = taskCmd(lines);
    else if (cmd === 'resume') res = resume(lines);
    else res = transition(lines, cmd);
    if ((cmd === 'start' || cmd === 'done') && !res?.nochange && !restored && dropStaleHandoff(lines, arg)) {
      res.what = `${res.what}; передача стёрта (шаг ${arg} в ней не назван)`;
    }

    // версия харнесса на доске меняется только обновлением (done 8.4) и apply-manifest
    const bump = cmd === 'apply-manifest' || (cmd === 'done' && arg === '8.4' && !res?.nochange);
    const shown = headerValue(lines, 'Версия харнесса');
    const kit = kitVersion();
    const verChanged = bump && kit && shown !== kit;
    const bodyChanged = joinLines(lines) !== before || restored || verChanged;
    if (res?.nochange && !bodyChanged) {
      console.log('без изменений');
    } else if (bodyChanged || cmd !== 'resume') {
      const version = !bump && shown && shown !== '—' ? shown : kit ?? shown;
      replaceHeader(lines, headerLines(manifest, { version, updated: stamp(now) }));
      writeAtomic(boardFile, joinLines(lines));
      if (cmd !== 'resume' || bodyChanged) {
        mkdirSync(join(root, 'docs'), { recursive: true });
        appendRunLog(root, { step: res?.step ?? arg ?? '—', what: res?.what ?? cmd, proof: res?.proof ?? '' }, now);
      }
      if (cmd !== 'resume') console.log(`доска: ${cmd} ${arg ?? ''} — ${res?.what ?? 'записано'}`.trim());
    }
  } finally {
    unlock();
  }
} catch (e) {
  if (!(e instanceof Refuse)) throw e;
  console.error(`Отказ: ${e.message}`);
  code = 1;
}
process.exit(code);

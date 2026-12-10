#!/usr/bin/env node
// Печать доски: где мы, что ждёт человека, ближайшая остановка ⏹. Только чтение.
//   node status-print.mjs [--all]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findProjectRoot } from './lib/project.mjs';
import { BOARD, ICONS, boardRows, handoffText, headerValue, nextStep, rowCells, sectionRange, splitLines } from './lib/board.mjs';

const STOPS = ['0.2б', '1.4', '1.5', '2.8', '5.5', '7.2'];
const PHASES = ['Старт', 'Бизнес-ТЗ', 'Дизайн', 'Тех-задания', 'Задачи', 'Проверка готового', 'Документация и поставка', 'Сервер', 'Жизнь продукта'];

const root = findProjectRoot();
if (!root) {
  console.error('Не нашёл project.yaml со строкой «harness: agent-harness» — запусти из папки проекта.');
  process.exit(1);
}
const file = join(root, BOARD);
if (!existsSync(file)) {
  console.error('Доски 00-status.md нет. Восстанови: node .harness/scripts/status-mark.mjs resume');
  process.exit(1);
}

const lines = splitLines(readFileSync(file, 'utf8'));
const rows = boardRows(lines);
const all = process.argv.includes('--all');

console.log(lines[0]);
for (const label of ['Объём', 'Набор', 'Стек', 'Дизайн-система', 'Демо', 'Версия харнесса', 'Обновлено']) {
  const v = headerValue(lines, label);
  if (v) console.log(`  ${label}: ${v}`);
}

const ho = handoffText(lines);
if (ho) console.log(`\nПередача:\n${ho}`);

console.log('');
for (let ph = 0; ph < PHASES.length; ph += 1) {
  const list = rows.filter((r) => r.step.startsWith(`${ph}.`));
  if (!list.length) continue;
  const closed = list.filter((r) => [ICONS.done, ICONS.skip, ICONS.na].includes(r.status)).length;
  const mark = closed === list.length ? ICONS.done : list.some((r) => r.status === ICONS.run) ? ICONS.run : list.some((r) => r.status !== ICONS.todo) ? '◐' : ICONS.todo;
  console.log(`${mark} Фаза ${ph}. ${PHASES[ph]} — ${closed}/${list.length}`);
  if (all || mark === ICONS.run || mark === '◐') {
    for (const r of list) console.log(`    ${r.status} ${r.step} ${r.title}${r.proof ? ` — ${r.proof}` : ''}`);
  }
}

const unknown = rows.filter((r) => !Object.values(ICONS).includes(r.status.replace(/️/g, '')));
const running = rows.filter((r) => r.status === ICONS.run);
const waiting = rows.filter((r) => r.status === ICONS.wait);
const stuck = rows.filter((r) => r.status === ICONS.stuck);
const next = running[0] ?? nextStep(lines, [ICONS.todo]);
const stop = rows.find((r) => STOPS.includes(r.step) && ![ICONS.done, ICONS.skip, ICONS.na].includes(r.status));

console.log('');
if (running.length) console.log(`Сейчас: ${running.map((r) => `${r.step} ${r.title}`).join('; ')}`);
else if (next) {
  const why = next.task ? ` — задача ${next.task}${next.taskWhat ? ` «${next.taskWhat}»` : ''}`
    : next.recheck ? ` — перепроверка круга 5.4 №${next.round}`
      : next.closeRound ? ` — круг №${next.round}: перепроверка сделана, закрыть круг или начать следующий` : '';
  console.log(`Дальше: ${next.step} ${next.title}${why}`);
}
else console.log('Все шаги закрыты.');
if (stop) console.log(`Ближайшая остановка ⏹: ${stop.step} ${stop.title}`);
if (waiting.length) console.log(`Ждут человека: ${waiting.map((r) => `${r.step} (${r.proof})`).join('; ')}`);
if (stuck.length) console.log(`Застряли: ${stuck.map((r) => r.step).join(', ')}`);
if (unknown.length) console.log(`Требует внимания: непонятный значок в ${unknown.map((r) => r.step).join(', ')}`);

const tasks = sectionRange(lines, 'Задачи фазы 4');
if (tasks) {
  const t = lines.slice(tasks[0] + 1, tasks[1]).map(rowCells).filter((c) => c && /^\d+$/.test(c[0]));
  if (t.length) console.log(`Задачи фазы 4: ${t.map((c) => `${c[0]} ${c[1]} [${c[3] || '☐'}]`).join('; ')}`);
}

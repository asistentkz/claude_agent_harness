#!/usr/bin/env node
// Журнал переходов доски и проверок: docs/run-log.md, строка на событие.
//   node run-log.mjs <шаг> <переход> [факт]
//   node run-log.mjs <N> --agents <запуски> --rounds <круги кода>:<круги безопасности> --result ok|ogovorki|stop [--side back|front]
//     — итог прогона задачи N (ah-build, process/10-build.md §5)
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, opt, positionals } from './lib/cli.mjs';
import { findProjectRoot } from './lib/project.mjs';
import { cellText, stamp } from './lib/board.mjs';

export const RUN_LOG = 'docs/run-log.md';

const HEADER = [
  '# Журнал',
  '',
  'Дописывает `status-mark.mjs` (переходы доски; итог `ah-check` — в proof шага) и `run-log.mjs` по процедуре; руками не правится.',
  '',
  '| Время | Шаг | Что | Факт |',
  '|---|---|---|---|',
  '',
].join('\n');

export function appendRunLog(root, { step = '—', what = '', proof = '' }, now = new Date()) {
  const dir = join(root, 'docs');
  const file = join(root, ...RUN_LOG.split('/'));
  mkdirSync(dir, { recursive: true });
  if (!existsSync(file)) writeFileSync(file, HEADER);
  appendFileSync(file, `| ${stamp(now)} | ${cellText(step)} | ${cellText(what)} | ${cellText(proof)} |\n`);
}

const RUN_FLAGS = ['--agents', '--rounds', '--result', '--side'];
const RESULTS = ['ok', 'ogovorki', 'stop'];

/** Строка итога прогона задачи из флагов; ошибка — текстом. */
export function buildRunEntry(argv) {
  const [n] = positionals(argv, RUN_FLAGS);
  const agents = opt(argv, '--agents');
  const rounds = opt(argv, '--rounds');
  const result = opt(argv, '--result');
  const side = opt(argv, '--side');
  if (!n) return { error: 'укажи номер задачи: run-log.mjs <N> --agents … --rounds … --result …' };
  if (!/^\d+$/.test(agents ?? '')) return { error: '--agents: число запусков агентов' };
  if (!/^\d+:\d+$/.test(rounds ?? '')) return { error: '--rounds: <круги ревью кода>:<круги безопасности>, например 1:0' };
  if (!RESULTS.includes(result)) return { error: `--result: ${RESULTS.join(' | ')}` };
  if (side && !['back', 'front'].includes(side)) return { error: '--side: back или front' };
  const [code, sec] = rounds.split(':');
  return {
    step: `задача ${n}`,
    what: `прогон ah-build${side ? ` (${side})` : ''}`,
    proof: `агентов ${agents} · круги ${code}:${sec} · итог ${result}`,
  };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const root = findProjectRoot();
  if (!root) {
    console.error('Запусти из папки проекта: нет project.yaml со строкой «harness: agent-harness».');
    process.exit(1);
  }
  if (RUN_FLAGS.some((f) => argv.includes(f))) {
    const e = buildRunEntry(argv);
    if (e.error) {
      console.error(`Отказ: ${e.error}`);
      process.exit(1);
    }
    appendRunLog(root, e);
    console.log(`журнал: ${e.step} — ${e.proof}`);
    process.exit(0);
  }
  const [step, what, proof] = argv;
  if (!step || !what) {
    console.error('Использование (из папки проекта): node run-log.mjs <шаг> <переход> [факт]\n  или: node run-log.mjs <N> --agents <запуски> --rounds <код>:<безопасность> --result ok|ogovorki|stop [--side back|front]');
    process.exit(1);
  }
  appendRunLog(root, { step, what, proof });
}

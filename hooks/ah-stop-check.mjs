#!/usr/bin/env node
// Stop: 1) быстрая проверка проекта `ah-check --fast` (manifest, ui, l10n — без стека и сети): красная — блок кодом 2
// один раз (повторная остановка с stop_hook_active проходит), причина агенту в stderr;
// 2) на доске идёт шаг (▶) — он закрыт или записана «Передача»? Без AGENT_HARNESS_STRICT_STOP=1 только напоминает.
// Вне проекта харнесса — код 0 и тишина. Файл самодостаточен (копия в ~/.claude/agent-harness/hooks/).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

function findRoot(start) {
  let dir = resolve(start);
  for (;;) {
    const f = join(dir, 'project.yaml');
    if (existsSync(f)) {
      try {
        if (readFileSync(f, 'utf8').replace(/^﻿/, '').split(/\r?\n/).some((l) => /^harness:\s*["']?agent-harness["']?\s*(#.*)?$/.test(l.trimEnd()))) return dir;
      } catch { /* не наш */ }
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;

let payload;
try {
  payload = JSON.parse(input.replace(/^﻿/, '') || '{}');
} catch {
  process.exit(0);
}
if (payload.stop_hook_active) process.exit(0);

const root = findRoot(payload.cwd || process.cwd());
if (!root) process.exit(0);

// ---- быстрая проверка: копия харнесса в проекте появляется на шаге 0.3 ----------------
const check = join(root, '.harness', 'scripts', 'ah-check.mjs');
if (existsSync(check)) {
  const r = spawnSync(process.execPath, [check, '--fast', '--json'], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, timeout: 60_000 });
  let res = null;
  try {
    res = JSON.parse(r.stdout ?? '');
  } catch { /* не JSON (нет зависимостей, сбой) — не блокируем */ }
  if (res && res.ok === false) {
    const red = (res.steps ?? []).filter((s) => s.status === 'red');
    process.stderr.write([
      'Быстрая проверка проекта (ah-check --fast) красная:',
      ...red.map((s) => `  ✗ ${s.name} — ${String(s.message ?? '').split('\n').join('\n    ')}`),
      'Почини до остановки: вердикт не пересматривается. Не выходит — status-mark stuck <шаг> --note "что не выходит".',
      '',
    ].join('\n'));
    process.exit(2);
  }
}

const board = join(root, '00-status.md');
if (!existsSync(board)) process.exit(0);
const text = readFileSync(board, 'utf8');
const lines = text.split(/\r?\n/);

let section = '';
const running = [];
for (const l of lines) {
  if (/^##\s/.test(l)) section = l.slice(3).trim();
  if (section !== 'Доска') continue;
  const c = l.trim().replace(/^\||\|$/g, '').split('|').map((s) => s.trim());
  if (/^\d+\.\d+\S*$/.test(c[0] ?? '') && c[2] === '▶') running.push(`${c[0]} ${c[1]}`);
}
if (!running.length) process.exit(0);
if (lines.some((l) => l.trim() === '## Передача')) process.exit(0);

const msg = `На доске идёт шаг ${running.join('; ')} (▶), а раздела «Передача» нет.\n`
  + 'Перед остановкой: закрой шаг (status-mark done <шаг> --proof "<факт>") или запиши передачу:\n'
  + '  node .harness/scripts/status-mark.mjs handoff --stopped "<где остановился>" --next "<что дальше>"';

if (process.env.AGENT_HARNESS_STRICT_STOP === '1') {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
}
console.log(`Напоминание: ${msg}`);
process.exit(0);

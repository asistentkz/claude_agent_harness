// run-log.mjs: строка перехода и итог прогона задачи (--agents/--rounds/--result/--side, process/10-build.md §5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeProject, readText, run } from '../helpers.mjs';

const log = (dir) => readText(path.join(dir, 'docs', 'run-log.md'));

test('run-log <шаг> <переход> [факт] — строка в docs/run-log.md', (t) => {
  const dir = makeProject(t);
  const r = run('scripts/run-log.mjs', ['5.1', 'сквозные тесты', 'ok 12'], { cwd: dir });
  assert.equal(r.code, 0, r.out);
  assert.match(log(dir), /\| 5\.1 \| сквозные тесты \| ok 12 \|/);
});

test('run-log <N> --agents --rounds --result --side — итог прогона задачи', (t) => {
  const dir = makeProject(t);
  const r = run('scripts/run-log.mjs', ['3', '--agents', '7', '--rounds', '2:1', '--result', 'ogovorki', '--side', 'back'], { cwd: dir });
  assert.equal(r.code, 0, r.out);
  assert.match(log(dir), /\| задача 3 \| прогон ah-build \(back\) \| агентов 7 · круги 2:1 · итог ogovorki \|/);
});

test('run-log прогона: неверный --result или --rounds — отказ, журнал не пишется', (t) => {
  const dir = makeProject(t);
  const bad = run('scripts/run-log.mjs', ['3', '--agents', '7', '--rounds', '2', '--result', 'ok'], { cwd: dir });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /--rounds/);
  const bad2 = run('scripts/run-log.mjs', ['3', '--agents', '7', '--rounds', '1:0', '--result', 'zeleno'], { cwd: dir });
  assert.equal(bad2.code, 1);
  assert.match(bad2.out, /--result/);
  assert.ok(!fs.existsSync(path.join(dir, 'docs', 'run-log.md')));
});

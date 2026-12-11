// scripts/lib/diff.mjs: размер PR без lock-файлов и данных тестов; шаг pr-size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importRepo } from '../helpers.mjs';

async function diff() {
  return importRepo('scripts/lib/diff.mjs');
}

async function goAdapter() {
  return (await importRepo('scripts/stacks/go.mjs')).default;
}

const NUMSTAT = [
  '120\t10\tbackend/internal/app/x.go',
  '40\t0\tbackend/internal/app/x_test.go',
  '500\t300\tbackend/go.sum',
  '50\t50\tbackend/tools/go.sum',
  '900\t0\tpackage-lock.json',
  '30\t0\tbackend/internal/app/testdata/case.json',
  '-\t-\tdocs/shot.png',
].join('\n');

test('NOT_COUNTED — массив общих исключений (lock-файлы)', async () => {
  const { NOT_COUNTED } = await diff();
  assert.ok(Array.isArray(NOT_COUNTED) && NOT_COUNTED.length > 0);
});

test('diffSize с адаптером go: go.sum, lock-файлы и testdata не считаются', async () => {
  const { diffSize } = await diff();
  const size = diffSize(NUMSTAT, [await goAdapter()]);
  assert.deepEqual(size, { code: 130, tests: 40 });
});

test('diffSize без адаптеров: кода нет — вне корней адаптеров ничего не считается', async () => {
  const { diffSize } = await diff();
  const size = diffSize(['900\t0\tpackage-lock.json', '10\t0\tyarn.lock', '7\t3\tpnpm-lock.yaml', '5\t0\tsrc/a.js'].join('\n'));
  assert.deepEqual(size, { code: 0, tests: 0 });
});

/** Фасет templates собирается из раскладки бэкенда (facets.templates). */
async function templatesAdapter() {
  const make = (await importRepo('scripts/stacks/templates.mjs')).default;
  const go = await goAdapter();
  return make(go.facets.templates, go);
}

test('diffSize: docs/, design/, .harness/, qa/ и 00-status.md на 800+ строк — не код, pr-size не красный', async () => {
  const { diffSize, checkPrSize } = await diff();
  const numstat = [
    '400\t0\tdocs/30-tz-obshchee.md',
    '400\t0\tdesign/maket.html',
    '300\t0\t.harness/scripts/ah-check.mjs',
    '50\t0\tqa/scenarios/vhod.json',
    '20\t5\t00-status.md',
    '12\t0\tbackend/internal/app/x.go',
  ].join('\n');
  const size = diffSize(numstat, [await goAdapter(), await templatesAdapter()]);
  assert.deepEqual(size, { code: 12, tests: 0 });
  assert.notEqual(checkPrSize(size).level, 'red');
});

test('diffSize: разметка фасета templates — код, vendor — нет', async () => {
  const { diffSize } = await diff();
  const size = diffSize(['30\t0\tbackend/web/templates/x.html', '900\t0\tbackend/web/static/vendor/lib.js', '5\t0\tbackend/README.md'].join('\n'),
    [await goAdapter(), await templatesAdapter()]);
  assert.deepEqual(size, { code: 30, tests: 0 });
});

test('diffSize: CRLF и пустые строки не ломают подсчёт', async () => {
  const { diffSize } = await diff();
  const size = diffSize('3\t1\tbackend/a.go\r\n\r\n2\t0\tbackend/a_test.go\r\n', [await goAdapter()]);
  assert.deepEqual(size, { code: 4, tests: 2 });
});

test('checkPrSize: больше 400 строк кода без тестов — красный', async () => {
  const { checkPrSize } = await diff();
  const r = checkPrSize({ code: 401, tests: 0 });
  assert.equal(r.level, 'red');
  assert.ok(typeof r.message === 'string' && r.message.length > 0);
});

test('checkPrSize: 350 строк кода — не красный', async () => {
  const { checkPrSize } = await diff();
  assert.notEqual(checkPrSize({ code: 350, tests: 0 }).level, 'red');
});

test('checkPrSize: тесты не входят в размер (100 кода + 900 тестов — не красный)', async () => {
  const { checkPrSize } = await diff();
  assert.notEqual(checkPrSize({ code: 100, tests: 900 }).level, 'red');
});

for (const id of ['python', 'php']) {
  test(`diffSize с адаптером ${id} (если поставлен): lock-файл стека не считается`, async (t) => {
    let a;
    try {
      a = (await importRepo(`scripts/stacks/${id}.mjs`)).default;
    } catch {
      t.skip(`не проверено: адаптер ${id} ещё не поставлен`);
      return;
    }
    const { diffSize } = await diff();
    const lines = a.lock.map((l) => `700\t200\t${a.root}/${l}`);
    assert.deepEqual(diffSize(lines.join('\n'), [a]), { code: 0, tests: 0 });
  });
}

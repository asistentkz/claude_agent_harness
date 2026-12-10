// Критерий 12: стоп-хуки вне проекта молчат; ah-stop-prostymi-slovami дожимает длинный ответ.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { FOREIGN_PROJECT_YAML, makeProject, readText, run, tmpDir, writeFiles } from '../helpers.mjs';

const HOOKS = ['ah-stop-check', 'ah-stop-prostymi-slovami', 'ah-stop-ritorika'];

const LONG_TECH = Array.from({ length: 30 }, (_, i) =>
  `Строка ${i + 1}: поправил обработчик в backend/internal/app, прогнал go test, всё зелёное, коммит сделан.`).join('\n');

const GOOD_BLOCK = '**Простыми словами:** Список дел теперь сохраняется. Проверка прошла. От тебя ничего не нужно.';
const BLOCK_NO_ACTION = '**Простыми словами:** Список дел теперь сохраняется. Проверка прошла без замечаний.';

/** Поддельный дом пользователя, чтобы хук не читал настройки машины. */
function fakeHomeEnv(t, extra = {}) {
  const home = tmpDir(t, 'ah-home-');
  writeFiles(home, { '.claude/settings.json': '{}\n' });
  return { ...process.env, HOME: home, USERPROFILE: home, ...extra };
}

function stop(hook, dir, message, env, extra = {}) {
  const payload = { session_id: 'test', hook_event_name: 'Stop', stop_hook_active: false, cwd: dir, last_assistant_message: message, ...extra };
  return run(`hooks/${hook}.mjs`, [], { cwd: dir, input: JSON.stringify(payload), env });
}

/** Проект харнесса со стилем ah-prostymi-slovami в настройках проекта. */
function styledProject(t, style = 'ah-prostymi-slovami') {
  return makeProject(t, { '.claude/settings.json': JSON.stringify({ outputStyle: style }, null, 2) });
}

for (const hook of HOOKS) {
  test(`${hook} вне проекта: код 0 и пустой вывод`, (t) => {
    const dir = tmpDir(t, 'ah-outside-');
    const r = stop(hook, dir, `${LONG_TECH}\nПродолжаем?`, fakeHomeEnv(t, { AGENT_HARNESS_STRICT_STOP: '1' }));
    assert.equal(r.code, 0, r.out);
    assert.equal(r.stdout.trim(), '');
    assert.equal(r.stderr.trim(), '');
  });

  test(`${hook} в чужом проекте (project.yaml без маркера): код 0 и пустой вывод`, (t) => {
    const dir = makeProject(t, {}, FOREIGN_PROJECT_YAML);
    const r = stop(hook, dir, `${LONG_TECH}\nПродолжаем?`, fakeHomeEnv(t, { AGENT_HARNESS_STRICT_STOP: '1' }));
    assert.equal(r.code, 0, r.out);
    assert.equal(r.stdout.trim(), '');
    assert.equal(r.stderr.trim(), '');
  });

  test(`${hook}: stop_hook_active — не зацикливается (0)`, (t) => {
    const dir = styledProject(t);
    const r = stop(hook, dir, LONG_TECH, fakeHomeEnv(t, { AGENT_HARNESS_STRICT_STOP: '1' }), { stop_hook_active: true });
    assert.equal(r.code, 0, r.out);
  });
}

// ---- ah-stop-prostymi-slovami ---------------------------------------------

test('prostymi-slovami: длинный ответ без блока «Простыми словами» → 2, просьба дописать блок', (t) => {
  const dir = styledProject(t);
  const r = stop('ah-stop-prostymi-slovami', dir, LONG_TECH, fakeHomeEnv(t));
  assert.equal(r.code, 2, r.out);
  assert.match(r.stderr, /Простыми словами/);
});

test('prostymi-slovami: блок есть, но без «От тебя нужно» → 2', (t) => {
  const dir = styledProject(t);
  const r = stop('ah-stop-prostymi-slovami', dir, `${BLOCK_NO_ACTION}\n\n${LONG_TECH}`, fakeHomeEnv(t));
  assert.equal(r.code, 2, r.out);
  assert.match(r.stderr, /От тебя нужно/);
});

test('prostymi-slovami: читаемый блок с «От тебя ничего не нужно» → 0', (t) => {
  const dir = styledProject(t);
  const r = stop('ah-stop-prostymi-slovami', dir, `${GOOD_BLOCK}\n\n${LONG_TECH}`, fakeHomeEnv(t));
  assert.equal(r.code, 0, r.out);
});

test('prostymi-slovami: блок со словами «От тебя нужно: …» → 0', (t) => {
  const dir = styledProject(t);
  const msg = `**Простыми словами:** Страница входа готова. От тебя нужно: открыть её и войти.\n\n${LONG_TECH}`;
  assert.equal(stop('ah-stop-prostymi-slovami', dir, msg, fakeHomeEnv(t)).code, 0);
});

test('prostymi-slovami: блок слишком длинный (больше 70 слов) → 2', (t) => {
  const dir = styledProject(t);
  const words = Array.from({ length: 80 }, () => 'слово').join(' ');
  const msg = `**Простыми словами:** ${words}. От тебя ничего не нужно.\n\n${LONG_TECH}`;
  assert.equal(stop('ah-stop-prostymi-slovami', dir, msg, fakeHomeEnv(t)).code, 2);
});

test('prostymi-slovami: короткий ответ без блока → 0', (t) => {
  const dir = styledProject(t);
  assert.equal(stop('ah-stop-prostymi-slovami', dir, 'Готово, тест зелёный.', fakeHomeEnv(t)).code, 0);
});

test('prostymi-slovami: человек выбрал другой стиль → 0', (t) => {
  const dir = styledProject(t, 'other-style');
  assert.equal(stop('ah-stop-prostymi-slovami', dir, LONG_TECH, fakeHomeEnv(t)).code, 0);
});

test('prostymi-slovami: стиль не задан нигде — считается включённым (канарейка) → 2', (t) => {
  const dir = makeProject(t);
  assert.equal(stop('ah-stop-prostymi-slovami', dir, LONG_TECH, fakeHomeEnv(t)).code, 2);
});

test('prostymi-slovami: корень находится и из вложенного cwd', (t) => {
  const dir = styledProject(t);
  writeFiles(dir, { 'backend/internal/.keep': '' });
  const nested = path.join(dir, 'backend', 'internal');
  assert.equal(stop('ah-stop-prostymi-slovami', nested, LONG_TECH, fakeHomeEnv(t)).code, 2);
});

// ---- ah-stop-ritorika ----------------------------------------------------------

test('ritorika: ответ кончается «Продолжаем?» → 2', (t) => {
  const dir = styledProject(t);
  const r = stop('ah-stop-ritorika', dir, `${GOOD_BLOCK}\n\nТЗ готово.\n\nПродолжаем?`, fakeHomeEnv(t));
  assert.equal(r.code, 2, r.out);
});

test('ritorika: вопрос о разрешении отправить наружу не ловится → 0', (t) => {
  const dir = styledProject(t);
  const r = stop('ah-stop-ritorika', dir, `${GOOD_BLOCK}\n\nВсё готово к отправке. Отправляем ветку на GitHub?`, fakeHomeEnv(t));
  assert.equal(r.code, 0, r.out);
});

// ---- ah-stop-check ---------------------------------------------------------------

const BOARD_RUNNING = `# Напоминалка

## Доска
| # | Шаг | Статус | Чем закрыт |
|---|---|---|---|
| 0.1 | Осмотр машины | ▶ | |
`;

test('stop-check без AGENT_HARNESS_STRICT_STOP только напоминает (0)', (t) => {
  const dir = makeProject(t, { '00-status.md': BOARD_RUNNING });
  const env = fakeHomeEnv(t);
  delete env.AGENT_HARNESS_STRICT_STOP;
  assert.equal(stop('ah-stop-check', dir, 'Готово.', env).code, 0);
});

test('stop-check строгий: ▶ без «Передачи» → 2', (t) => {
  const dir = makeProject(t, { '00-status.md': BOARD_RUNNING });
  const r = stop('ah-stop-check', dir, 'Готово.', fakeHomeEnv(t, { AGENT_HARNESS_STRICT_STOP: '1' }));
  assert.equal(r.code, 2, r.out);
});

test('stop-check строгий: ▶ с разделом «Передача» → 0', (t) => {
  const board = BOARD_RUNNING.replace('## Доска', '## Передача\n- Остановился: шаг 0.1\n- Дальше: закрыть 0.1\n\n## Доска');
  const dir = makeProject(t, { '00-status.md': board });
  assert.equal(stop('ah-stop-check', dir, 'Готово.', fakeHomeEnv(t, { AGENT_HARNESS_STRICT_STOP: '1' })).code, 0);
});


// ---- ah-stop-check: быстрая проверка ah-check --fast -------------------------------

/** Подставной .harness/scripts/ah-check.mjs: печатает заданный JSON и пишет аргументы в args.txt. */
function stubCheck(dir, res) {
  writeFiles(dir, {
    '.harness/scripts/ah-check.mjs': [
      "import { writeFileSync } from 'node:fs';",
      "writeFileSync(new URL('./args.txt', import.meta.url), process.argv.slice(2).join(' '));",
      `process.stdout.write(${JSON.stringify(JSON.stringify(res))});`,
      `process.exit(${res.ok ? 0 : 1});`,
      '',
    ].join('\n'),
  });
}

const RED = { ok: false, steps: [{ name: 'manifest', status: 'ok', message: 'ok' }, { name: 'ui', status: 'red', message: 'нет метки data-qa у кнопки' }] };

test('stop-check: ah-check --fast красный → 2 один раз, причина в stderr', (t) => {
  const dir = makeProject(t);
  stubCheck(dir, RED);
  const env = fakeHomeEnv(t);
  delete env.AGENT_HARNESS_STRICT_STOP;
  const r = stop('ah-stop-check', dir, 'Готово.', env);
  assert.equal(r.code, 2, r.out);
  assert.match(r.stderr, /ah-check --fast/);
  assert.match(r.stderr, /ui — нет метки data-qa/);
  assert.equal(readText(path.join(dir, '.harness', 'scripts', 'args.txt')), '--fast --json');
  const again = stop('ah-stop-check', dir, 'Готово.', env, { stop_hook_active: true });
  assert.equal(again.code, 0, 'повторная остановка не блокируется');
});

test('stop-check: ah-check --fast зелёный, доска без ▶ → 0', (t) => {
  const dir = makeProject(t);
  stubCheck(dir, { ok: true, steps: [{ name: 'manifest', status: 'ok', message: 'ok' }] });
  assert.equal(stop('ah-stop-check', dir, 'Готово.', fakeHomeEnv(t, { AGENT_HARNESS_STRICT_STOP: '1' })).code, 0);
});

test('stop-check: ah-check не отдал JSON (нет зависимостей) — не блокирует', (t) => {
  const dir = makeProject(t);
  writeFiles(dir, { '.harness/scripts/ah-check.mjs': "console.error('Не установлены библиотеки'); process.exit(1);\n" });
  const env = fakeHomeEnv(t);
  delete env.AGENT_HARNESS_STRICT_STOP;
  assert.equal(stop('ah-stop-check', dir, 'Готово.', env).code, 0);
});

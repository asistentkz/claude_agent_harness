// Прогон шагов адаптеров: deps → format → lint → types → [testdb] → test → build → audit.
// Красный шаг не обрывает прогон — кроме deps: без зависимостей остальные шаги адаптера красные «не запускался».
// testdb: при postgres и известном TEST_DATABASE_URL — миграции вверх на тестовую базу, затем test с этой переменной.
// PATH каждой команды начинается с папок рантайма, найденных doctor (тот же exe, что видит doctor).
import { join } from 'node:path';
import { exec as realExec, isMissingTool, DEFAULT_TIMEOUT } from '../lib/exec.mjs';
import { toolDirs as findToolDirs, withPath } from '../lib/tools.mjs';
import { judgeAudit } from './audit.mjs';

export const ORDER = ['deps', 'format', 'lint', 'types', 'test', 'build', 'audit'];
const TAIL = 40;

const tail = (text, n = TAIL) => String(text ?? '').trimEnd().split(/\r?\n/).slice(-n).join('\n');
const show = (c) => [c.cmd, ...(c.args ?? [])].join(' ');

function installHint(adapter, cmd) {
  const req = (adapter.doctor ?? []).find((d) => d.cmd?.[0] === cmd || d.id === cmd);
  return req ? ' — установка: node .harness/scripts/doctor.mjs' : '';
}

/** Команды шага в порядке выполнения. */
function commandsFor(adapter, step, ci) {
  const s = adapter.steps?.[step];
  if (!s) return [];
  if (step === 'lint' || step === 'deps') return s;
  if (step === 'test' && ci && s.ci) return [s.ci];
  return [s];
}

/** Окружение миграций тестовой базы и шага test (значение не печатается). */
export const testDbEnv = (url) => ({ APP_ENV: 'test', DATABASE_URL: url, TEST_DATABASE_URL: url });

/** Маска значения строки подключения: само значение и пароль из него. */
function hider(url) {
  if (!url) return (s) => s;
  let pw = '';
  try {
    pw = decodeURIComponent(new URL(url).password ?? '');
  } catch { /* не URL — маскируем целиком */ }
  return (s) => {
    let out = String(s ?? '').split(url).join('***');
    if (pw.length >= 4) out = out.split(pw).join('***');
    return out;
  };
}

/**
 * Миграции с нуля в --ci: вверх, вниз, снова вверх (правило migrations-reversible) — только на тестовой базе:
 * DATABASE_URL = TEST_DATABASE_URL, иначе каркас взял бы рабочую базу из .env и откатил её. Нет тестовой базы — красный, без запуска.
 */
export async function migrateCycle(adapter, { root, exec = realExec, pathEnv = {}, broken = null, testDbUrl = null } = {}) {
  const name = `${adapter.id}:migrate`;
  if (broken) return [{ name, status: 'red', message: `не запускался: ${broken}` }];
  if (!testDbUrl) return [{ name, status: 'red', message: 'нет тестовой базы (TEST_DATABASE_URL) — миграции вверх-вниз-вверх не запускались; его задаёт ah-check.yml (sync-to-project)' }];
  const hide = hider(testDbUrl);
  const cwd = join(root, ...String(adapter.root).split('/'));
  for (const dir of ['up', 'down', 'up']) {
    const c = adapter.run.migrate[dir];
    const r = await exec(c.cmd, c.args ?? [], { cwd, env: { ...pathEnv, ...(c.env ?? {}), ...testDbEnv(testDbUrl) } });
    if (r.code !== 0) {
      return [{ name, status: 'red', message: `миграция ${dir} не прошла [rule:migrations-reversible]`, output: tail(hide(`${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim())) }];
    }
  }
  return [{ name, status: 'ok', message: 'миграции вверх, вниз и снова вверх на тестовой базе (TEST_DATABASE_URL)' }];
}

/**
 * runSteps(adapters, { root, exec, ci, delivery, now, postgres, testDbUrl, toolDirs, afterDeps }) → [{ name, status, message, output? }].
 * exec(cmd, args, { cwd, env, timeoutMs }) — подменяется в тестах; toolDirs по умолчанию — от doctor (lib/tools).
 * afterDeps(adapter, { broken, pathEnv }) → [результаты] — сразу после deps, до остальных шагов (миграции с нуля в --ci).
 */
export async function runSteps(adapters, {
  root, exec = realExec, ci = false, delivery = false, now = new Date(), postgres = false, testDbUrl = null, toolDirs = null, afterDeps = null,
} = {}) {
  const results = [];
  const hide = hider(testDbUrl);
  const dirs = toolDirs ?? findToolDirs(adapters);
  const pathEnv = withPath(dirs);

  /** Один вызов: { ok, result } — result уже в виде строки отчёта (без audit). */
  async function call(adapter, name, c, extraEnv = {}) {
    const cwd = join(root, ...String(c.cwd ?? adapter.root ?? '.').split('/'));
    const r = await exec(c.cmd, c.args ?? [], { cwd, env: { ...pathEnv, ...(c.env ?? {}), ...extraEnv }, timeoutMs: c.timeoutMs ?? DEFAULT_TIMEOUT });
    const output = hide(`${r.stdout ?? ''}${r.stderr ? `\n${r.stderr}` : ''}`);
    if (isMissingTool(r)) return { r, output, bad: { name, status: 'red', message: `${c.cmd} не установлен — нет инструмента (${show(c)})${installHint(adapter, c.cmd)}` } };
    if (r.timedOut) return { r, output, bad: { name, status: 'red', message: `таймаут ${Math.round((c.timeoutMs ?? DEFAULT_TIMEOUT) / 60_000)} мин (${show(c)})`, output: tail(output) } };
    return { r, output, bad: null };
  }

  for (const adapter of adapters) {
    if (!adapter.steps) continue;
    let broken = null; // причина, по которой остальные шаги адаптера не запускаются
    let testBlocked = null;
    for (const step of ORDER) {
      const name = `${adapter.id}:${step}`;
      const cmds = commandsFor(adapter, step, ci);
      if (!cmds.length) {
        if (step === 'deps' && afterDeps) results.push(...await afterDeps(adapter, { broken, pathEnv }));
        continue;
      }
      if (broken) {
        results.push({ name, status: 'red', message: `не запускался: ${broken}` });
        continue;
      }

      let stepEnv = {};
      if (step === 'test' && postgres && adapter.run?.migrate?.up) {
        const tname = `${adapter.id}:testdb`;
        if (!testDbUrl) {
          if (ci) {
            results.push({ name: tname, status: 'red', message: 'в CI нет TEST_DATABASE_URL — тесты с базой не запустятся; его задаёт ah-check.yml (sync-to-project)' });
            testBlocked = 'нет тестовой базы (TEST_DATABASE_URL)';
          } else {
            results.push({ name: tname, status: 'skip', message: 'TEST_DATABASE_URL не задан — тесты с базой пропустятся; его создаёт init-env' });
          }
        } else {
          const c = adapter.run.migrate.up;
          const { r, output, bad } = await call(adapter, tname, c, testDbEnv(testDbUrl));
          if (bad) {
            results.push(bad);
            testBlocked = 'миграции тестовой базы не прошли (testdb)';
          } else if (r.code !== 0) {
            results.push({ name: tname, status: 'red', message: `миграции тестовой базы не прошли: ${show(c)} — код ${r.code}`, output: tail(output) });
            testBlocked = 'миграции тестовой базы не прошли (testdb)';
          } else {
            results.push({ name: tname, status: 'ok', message: `${show(c)} на тестовой базе (TEST_DATABASE_URL)` });
            stepEnv = { TEST_DATABASE_URL: testDbUrl };
          }
        }
        if (testBlocked) {
          results.push({ name, status: 'red', message: `не запускался: ${testBlocked}` });
          continue;
        }
      }

      for (const c of cmds) {
        const { r, output, bad } = await call(adapter, name, c, stepEnv);
        if (bad) {
          results.push(bad);
          if (step === 'deps') break;
          continue;
        }
        if (step === 'audit') {
          const parsed = c.parse ? c.parse(output, r.code) : { network: true, findings: [], failed: r.code !== 0 };
          for (const v of await judgeAudit(parsed, { root, now, delivery })) {
            results.push({ name, ...v, ...(v.status === 'red' && parsed.failed ? { output: tail(output) } : {}) });
          }
          continue;
        }
        if (c.failIfOutput && String(r.stdout ?? '').trim()) {
          results.push({ name, status: 'red', message: `${show(c)} нашёл нарушения:\n${tail(hide(r.stdout), 20)}`, output: tail(output) });
          continue;
        }
        if (r.code !== 0) {
          results.push({ name, status: 'red', message: `${show(c)} — код ${r.code}`, output: tail(output) });
          if (step === 'deps') break;
          continue;
        }
        results.push({ name, status: 'ok', message: show(c) });
      }
      if (step === 'deps' && results.some((x) => x.name === name && x.status === 'red')) {
        broken = `зависимости не поставились (${name})`;
      }
      if (step === 'deps' && afterDeps) results.push(...await afterDeps(adapter, { broken, pathEnv }));
    }
  }
  return results;
}

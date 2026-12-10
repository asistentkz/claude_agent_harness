// Прогон шагов адаптеров: format → lint → types → test → build → audit. Красный шаг не обрывает прогон.
import { join } from 'node:path';
import { exec as realExec, isMissingTool, DEFAULT_TIMEOUT } from '../lib/exec.mjs';
import { judgeAudit } from './audit.mjs';

export const ORDER = ['format', 'lint', 'types', 'test', 'build', 'audit'];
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
  if (step === 'lint') return s;
  if (step === 'test' && ci && s.ci) return [s.ci];
  return [s];
}

/**
 * runSteps(adapters, { root, exec, ci, delivery, now }) → [{ name, status, message, output? }].
 * exec(cmd, args, { cwd, env, timeoutMs }) — подменяется в тестах.
 */
export async function runSteps(adapters, { root, exec = realExec, ci = false, delivery = false, now = new Date() } = {}) {
  const results = [];
  for (const adapter of adapters) {
    if (!adapter.steps) continue;
    for (const step of ORDER) {
      const name = `${adapter.id}:${step}`;
      for (const c of commandsFor(adapter, step, ci)) {
        const cwd = join(root, ...String(c.cwd ?? adapter.root ?? '.').split('/'));
        const r = await exec(c.cmd, c.args ?? [], { cwd, env: c.env, timeoutMs: c.timeoutMs ?? DEFAULT_TIMEOUT });
        const output = `${r.stdout ?? ''}${r.stderr ? `\n${r.stderr}` : ''}`;
        if (isMissingTool(r)) {
          results.push({ name, status: 'red', message: `${c.cmd} не установлен — нет инструмента (${show(c)})${installHint(adapter, c.cmd)}` });
          continue;
        }
        if (r.timedOut) {
          results.push({ name, status: 'red', message: `таймаут ${Math.round((c.timeoutMs ?? DEFAULT_TIMEOUT) / 60_000)} мин (${show(c)})`, output: tail(output) });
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
          results.push({ name, status: 'red', message: `${show(c)} нашёл нарушения:\n${tail(r.stdout, 20)}`, output: tail(output) });
          continue;
        }
        if (r.code !== 0) {
          results.push({ name, status: 'red', message: `${show(c)} — код ${r.code}`, output: tail(output) });
          continue;
        }
        results.push({ name, status: 'ok', message: show(c) });
      }
    }
  }
  return results;
}

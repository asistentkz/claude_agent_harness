// Выбор адаптеров по манифесту и проверка формы адаптера (docs/arch/stack-adapter.md §1).
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const IDS = ['go', 'python', 'php', 'templates', 'vite'];
const HERE = dirname(fileURLToPath(import.meta.url));

export async function loadAdapter(id) {
  if (!IDS.includes(id)) throw new Error(`неизвестный стек «${id}»`);
  const file = join(HERE, `${id}.mjs`);
  if (!existsSync(file)) throw new Error(`адаптер «${id}» в этой версии харнесса не поставляется`);
  return (await import(new URL(`./${id}.mjs`, import.meta.url))).default;
}

/** [backend, frontend?] по project.yaml; frontend.kind: none — без фасета. */
export async function adaptersFor(manifest) {
  const out = [await loadAdapter(manifest?.backend?.language)];
  const kind = manifest?.frontend?.kind;
  if (kind && kind !== 'none') out.push(await loadAdapter(kind));
  return out;
}

const isArr = (v) => Array.isArray(v);
const isStrArr = (v) => isArr(v) && v.every((x) => typeof x === 'string');
const isFn = (v) => typeof v === 'function';

function checkCmd(c, name, problems) {
  if (!c || typeof c !== 'object') return problems.push(`${name}: ожидалась команда {cmd, args}`);
  if (typeof c.cmd !== 'string' || !c.cmd) problems.push(`${name}.cmd: нужна строка`);
  if (c.args !== undefined && !isStrArr(c.args)) problems.push(`${name}.args: нужен массив строк`);
  return undefined;
}

/** Список проблем формы адаптера; [] — адаптер соответствует контракту. */
export function checkAdapter(a) {
  const p = [];
  if (!a || typeof a !== 'object') return ['адаптер: ожидался объект'];
  if (!IDS.includes(a.id)) p.push(`id: ожидалось одно из ${IDS.join(', ')}`);
  if (!['backend', 'frontend'].includes(a.kind)) p.push('kind: ожидалось backend или frontend');
  if (typeof a.root !== 'string') p.push('root: нужна строка');
  if (!isStrArr(a.detect)) p.push('detect: нужен массив строк');
  if (!a.code || !isStrArr(a.code.ext) || !isStrArr(a.code.skip)) p.push('code: нужны ext и skip (массивы строк)');
  if (!a.tests || !isFn(a.tests.isTest)) p.push('tests.isTest: нужна функция');
  if (!a.tests || !isFn(a.tests.candidates)) p.push('tests.candidates: нужна функция');
  if (!a.tests || !isStrArr(a.tests.data)) p.push('tests.data: нужен массив строк');
  if (a.tests?.pairing !== undefined && typeof a.tests.pairing !== 'boolean') p.push('tests.pairing: нужно true или false');
  if (!isStrArr(a.lock)) p.push('lock: нужен массив строк');
  if (!isStrArr(a.notCounted)) p.push('notCounted: нужен массив строк');
  if (!isStrArr(a.permissions)) p.push('permissions: нужен массив строк');
  if (!isStrArr(a.gitignore)) p.push('gitignore: нужен массив строк');
  if (!isArr(a.doctor)) p.push('doctor: нужен массив требований');
  else {
    a.doctor.forEach((d, i) => {
      if (typeof d?.id !== 'string') p.push(`doctor[${i}].id: нужна строка`);
      if (!isStrArr(d?.cmd)) p.push(`doctor[${i}].cmd: нужен массив строк`);
      for (const os of ['windows', 'mac', 'linux']) {
        if (!isStrArr(d?.install?.[os])) p.push(`doctor[${i}].install.${os}: нужен массив команд`);
      }
      if (d?.when !== undefined && !['storage-postgres', 'frontend', 'always'].includes(d.when)) p.push(`doctor[${i}].when: неизвестное условие`);
    });
  }
  if (a.ui !== undefined && (!isStrArr(a.ui?.ext) || typeof a.ui?.pages !== 'string')) p.push('ui: нужны ext (массив) и pages (строка)');
  if (a.l10n !== undefined && typeof a.l10n?.glob !== 'string') p.push('l10n.glob: нужна строка');
  if (a.steps !== undefined) {
    const s = a.steps;
    for (const k of ['format', 'types', 'build']) if (s[k] !== undefined) checkCmd(s[k], `steps.${k}`, p);
    if (s.lint !== undefined) {
      if (!isArr(s.lint)) p.push('steps.lint: нужен массив команд');
      else s.lint.forEach((c, i) => checkCmd(c, `steps.lint[${i}]`, p));
    }
    if (s.test !== undefined) {
      checkCmd(s.test, 'steps.test', p);
      if (s.test.ci !== undefined) checkCmd(s.test.ci, 'steps.test.ci', p);
    }
    if (s.audit !== undefined) {
      checkCmd(s.audit, 'steps.audit', p);
      if (s.audit.network !== true) p.push('steps.audit.network: должно быть true (аудиту нужна сеть)');
      if (!isFn(s.audit.parse)) p.push('steps.audit.parse: нужна функция разбора вывода');
    }
  }
  if (a.run !== undefined) {
    checkCmd(a.run.dev, 'run.dev', p);
    if (typeof a.run.health?.path !== 'string') p.push('run.health.path: нужна строка');
    if (typeof a.run.port !== 'number') p.push('run.port: нужно число');
    if (a.run.migrate !== undefined) for (const k of ['up', 'down', 'status']) checkCmd(a.run.migrate[k], `run.migrate.${k}`, p);
  }
  if (a.env !== undefined && (typeof a.env.defaults !== 'object' || !isStrArr(a.env.generated))) p.push('env: нужны defaults (объект) и generated (массив)');
  return p;
}

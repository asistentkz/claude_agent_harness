// Выбор адаптеров по манифесту и проверка формы адаптера v2 (docs/arch/stack-adapter.md §1–§2).
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import makeTemplates from './templates.mjs';

export const IDS = ['go', 'python', 'php', 'templates', 'vite'];
const HERE = dirname(fileURLToPath(import.meta.url));

export async function loadAdapter(id) {
  if (!IDS.includes(id)) throw new Error(`неизвестный стек «${id}»`);
  if (id === 'templates') throw new Error('templates — фасет: его раскладку объявляет адаптер бэкенда (facets.templates), см. adaptersFor');
  const file = join(HERE, `${id}.mjs`);
  if (!existsSync(file)) throw new Error(`адаптер «${id}» в этой версии харнесса не поставляется`);
  return (await import(new URL(`./${id}.mjs`, import.meta.url))).default;
}

/** Фасет экрана для бэкенда: templates собирается из backend.facets.templates. */
export function facetFor(backend, kind) {
  if (kind !== 'templates') return null;
  const layout = backend?.facets?.templates;
  if (!layout) {
    throw new Error(`стек «${backend?.id ?? '?'}» не объявляет раскладку серверных шаблонов (facets.templates) — frontend.kind: templates для него недоступен`);
  }
  return makeTemplates(layout, backend);
}

/** [backend, frontend?] по project.yaml; frontend.kind: none — без фасета. */
export async function adaptersFor(manifest) {
  const backend = await loadAdapter(manifest?.backend?.language);
  const out = [backend];
  const kind = manifest?.frontend?.kind;
  if (kind === 'templates') out.push(facetFor(backend, kind));
  else if (kind && kind !== 'none') out.push(await loadAdapter(kind));
  return out;
}

const isArr = (v) => Array.isArray(v);
const isStrArr = (v) => isArr(v) && v.every((x) => typeof x === 'string');
const isFn = (v) => typeof v === 'function';
const isObj = (v) => Boolean(v) && typeof v === 'object' && !isArr(v);
const isStrMap = (v) => isObj(v) && Object.values(v).every((x) => typeof x === 'string');

const SYNTAX = ['go', 'jinja', 'blade'];
const CHECKS = ['version', 'probe'];
const ENCODINGS = ['hex', 'base64'];
const WRAPPER = /\.(bat|cmd|ps1|sh)$/i;

/** cmd — имя exe из PATH или process.execPath; путь к обёртке (vendor/bin/x, *.bat, *.cmd) запрещён. */
function checkCmd(c, name, p) {
  if (!isObj(c)) return p.push(`${name}: ожидалась команда {cmd, args}`);
  if (typeof c.cmd !== 'string' || !c.cmd) p.push(`${name}.cmd: нужна строка`);
  else if (c.cmd !== process.execPath && (/[\\/]/.test(c.cmd) || WRAPPER.test(c.cmd))) {
    p.push(`${name}.cmd: «${c.cmd}» — нужен exe из PATH (путь к обёртке не запускается без оболочки на Windows): php vendor/bin/x, а не vendor/bin/x`);
  }
  if (c.args !== undefined && !isStrArr(c.args)) p.push(`${name}.args: нужен массив строк`);
  if (c.cwd !== undefined && typeof c.cwd !== 'string') p.push(`${name}.cwd: нужна строка`);
  if (c.env !== undefined && !isStrMap(c.env)) p.push(`${name}.env: нужен объект строк`);
  if (c.failIfOutput !== undefined && typeof c.failIfOutput !== 'boolean') p.push(`${name}.failIfOutput: нужно true или false`);
  if (c.timeoutMs !== undefined && !(typeof c.timeoutMs === 'number' && c.timeoutMs > 0)) p.push(`${name}.timeoutMs: нужно положительное число`);
  return undefined;
}

function checkCmdList(list, name, p) {
  if (!isArr(list)) return p.push(`${name}: нужен массив команд`);
  list.forEach((c, i) => checkCmd(c, `${name}[${i}]`, p));
  return undefined;
}

function checkUi(ui, name, p) {
  if (!isObj(ui) || !isStrArr(ui.ext) || typeof ui.pages !== 'string') return p.push(`${name}: нужны ext (массив) и pages (строка)`);
  if (ui.styles !== undefined && typeof ui.styles !== 'string') p.push(`${name}.styles: нужна строка`);
  if (ui.syntax !== undefined && !SYNTAX.includes(ui.syntax)) p.push(`${name}.syntax: ожидалось одно из ${SYNTAX.join(', ')}`);
  return undefined;
}

function checkTemplatesFacet(f, p) {
  const n = 'facets.templates';
  if (!isObj(f)) return p.push(`${n}: нужен объект раскладки`);
  if (!isStrArr(f.detect)) p.push(`${n}.detect: нужен массив строк`);
  if (!isObj(f.code) || !isStrArr(f.code.ext) || !isStrArr(f.code.skip)) p.push(`${n}.code: нужны ext и skip (массивы строк)`);
  if (f.notCounted !== undefined && !isStrArr(f.notCounted)) p.push(`${n}.notCounted: нужен массив строк`);
  checkUi(f.ui, `${n}.ui`, p);
  if (isObj(f.ui) && !SYNTAX.includes(f.ui.syntax)) p.push(`${n}.ui.syntax: обязателен, одно из ${SYNTAX.join(', ')}`);
  if (!isObj(f.l10n) || typeof f.l10n.glob !== 'string') p.push(`${n}.l10n.glob: нужна строка`);
  return undefined;
}

function checkDoctor(list, p) {
  if (!isArr(list)) return p.push('doctor: нужен массив требований');
  const ids = list.map((d) => d?.id);
  list.forEach((d, i) => {
    const n = `doctor[${i}]`;
    if (typeof d?.id !== 'string') p.push(`${n}.id: нужна строка`);
    if (!isStrArr(d?.cmd) || !d.cmd.length) p.push(`${n}.cmd: нужен непустой массив строк`);
    for (const os of ['windows', 'mac', 'linux']) {
      if (!isStrArr(d?.install?.[os])) p.push(`${n}.install.${os}: нужен массив команд`);
    }
    if (d?.when !== undefined && !['storage-postgres', 'frontend', 'always'].includes(d.when)) p.push(`${n}.when: неизвестное условие`);
    if (d?.check !== undefined && !CHECKS.includes(d.check)) p.push(`${n}.check: ожидалось ${CHECKS.join(' или ')}`);
    if (d?.needs !== undefined && (typeof d.needs !== 'string' || !ids.includes(d.needs) || d.needs === d.id)) p.push(`${n}.needs: нужен id другого требования этого адаптера`);
    if (d?.min !== undefined && typeof d.min !== 'string') p.push(`${n}.min: нужна строка версии`);
    if (d?.paths !== undefined && !(isObj(d.paths) && Object.values(d.paths).every(isStrArr))) p.push(`${n}.paths: нужен объект { ОС: [пути] }`);
    if (d?.postInstall !== undefined && typeof d.postInstall !== 'string') p.push(`${n}.postInstall: нужна строка`);
  });
  return undefined;
}

function checkRun(r, p) {
  if (!isObj(r)) return p.push('run: нужен объект');
  checkCmd(r.dev, 'run.dev', p);
  if (!isFn(r.serve)) p.push('run.serve: нужна функция (addr) => команда');
  else {
    let c;
    try {
      c = r.serve({ host: '127.0.0.1', port: Number(r.port) || 8080, adminPort: typeof r.adminPort === 'number' ? r.adminPort : null });
    } catch (e) {
      p.push(`run.serve: упала на пробном адресе — ${e.message}`);
    }
    if (c !== undefined) checkCmd(c, 'run.serve(addr)', p);
  }
  for (const k of ['fmt', 'qaUser']) if (r[k] !== undefined) checkCmd(r[k], `run.${k}`, p);
  if (r.adminFirst !== undefined) {
    if (!isFn(r.adminFirst)) p.push('run.adminFirst: нужна функция (login) => команда');
    else checkCmd(r.adminFirst('first-admin'), 'run.adminFirst(login)', p);
  }
  if (r.migrate !== undefined) for (const k of ['up', 'down', 'status']) checkCmd(r.migrate?.[k], `run.migrate.${k}`, p);
  if (typeof r.health?.path !== 'string') p.push('run.health.path: нужна строка');
  if (typeof r.port !== 'number') p.push('run.port: нужно число');
  if (r.adminPort !== undefined && typeof r.adminPort !== 'number') p.push('run.adminPort: нужно число');
  if (r.adminAddr !== undefined) p.push('run.adminAddr: в контракте v2 заменён на run.adminPort (число)');
  if (r.ready !== undefined) {
    if (typeof r.ready?.path !== 'string') p.push('run.ready.path: нужна строка');
    if (!['admin', 'public'].includes(r.ready?.on)) p.push('run.ready.on: ожидалось admin или public');
    else if (r.ready.on === 'admin' && typeof r.adminPort !== 'number') p.push('run.ready.on: admin требует run.adminPort');
  }
  return undefined;
}

function checkEnv(e, p) {
  if (!isObj(e) || !isStrMap(e.defaults) || !isArr(e.generated)) return p.push('env: нужны defaults (объект строк) и generated (массив)');
  e.generated.forEach((g, i) => {
    if (typeof g === 'string' && g) return;
    const n = `env.generated[${i}]`;
    if (!isObj(g) || typeof g.name !== 'string' || !g.name) return p.push(`${n}: строка или { name, bytes?, encoding?, prefix? }`);
    if (g.bytes !== undefined && !(Number.isInteger(g.bytes) && g.bytes >= 16)) p.push(`${n}.bytes: целое не меньше 16`);
    if (g.encoding !== undefined && !ENCODINGS.includes(g.encoding)) p.push(`${n}.encoding: ожидалось ${ENCODINGS.join(' или ')}`);
    if (g.prefix !== undefined && typeof g.prefix !== 'string') p.push(`${n}.prefix: нужна строка`);
    return undefined;
  });
  return undefined;
}

/** Список проблем формы адаптера; [] — адаптер соответствует контракту v2. */
export function checkAdapter(a) {
  const p = [];
  if (!isObj(a)) return ['адаптер: ожидался объект'];
  if (!IDS.includes(a.id)) p.push(`id: ожидалось одно из ${IDS.join(', ')}`);
  if (!['backend', 'frontend'].includes(a.kind)) p.push('kind: ожидалось backend или frontend');
  if (typeof a.root !== 'string') p.push('root: нужна строка');
  if (!isStrArr(a.detect)) p.push('detect: нужен массив строк');
  if (!a.code || !isStrArr(a.code.ext) || !isStrArr(a.code.skip)) p.push('code: нужны ext и skip (массивы строк)');
  if (a.secretScanSkip !== undefined && !isStrArr(a.secretScanSkip)) p.push('secretScanSkip: нужен массив строк (glob-и зависимостей и кешей)');
  if (!a.tests || !isFn(a.tests.isTest)) p.push('tests.isTest: нужна функция');
  if (!a.tests || !isFn(a.tests.candidates)) p.push('tests.candidates: нужна функция');
  if (!a.tests || !isStrArr(a.tests.data)) p.push('tests.data: нужен массив строк');
  if (a.tests?.pairing !== undefined && typeof a.tests.pairing !== 'boolean') p.push('tests.pairing: нужно true или false');
  if (!isStrArr(a.lock)) p.push('lock: нужен массив строк');
  if (!isStrArr(a.notCounted)) p.push('notCounted: нужен массив строк');
  if (!isStrArr(a.permissions)) p.push('permissions: нужен массив строк');
  if (!isStrArr(a.gitignore)) p.push('gitignore: нужен массив строк');
  checkDoctor(a.doctor, p);
  if (a.ui !== undefined) checkUi(a.ui, 'ui', p);
  if (a.l10n !== undefined && typeof a.l10n?.glob !== 'string') p.push('l10n.glob: нужна строка');
  if (a.facets !== undefined) {
    if (!isObj(a.facets)) p.push('facets: нужен объект');
    else if (a.facets.templates !== undefined) checkTemplatesFacet(a.facets.templates, p);
  }
  if (a.steps !== undefined) {
    const s = a.steps;
    if (s.deps !== undefined) checkCmdList(s.deps, 'steps.deps', p);
    for (const k of ['format', 'types', 'build', 'e2e']) if (s[k] !== undefined) checkCmd(s[k], `steps.${k}`, p);
    if (s.lint !== undefined) checkCmdList(s.lint, 'steps.lint', p);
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
  if (a.run !== undefined) checkRun(a.run, p);
  if (a.env !== undefined) checkEnv(a.env, p);
  if (a.ci !== undefined) {
    if (!isObj(a.ci) || !isArr(a.ci.setup)) p.push('ci.setup: нужен массив шагов');
    if (a.ci?.services !== undefined && !isObj(a.ci.services)) p.push('ci.services: нужен объект');
    if (a.ci?.env !== undefined && !isStrMap(a.ci.env)) p.push('ci.env: нужен объект строк');
  }
  return p;
}

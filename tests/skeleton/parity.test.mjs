// Паритет поведения каркасов: одни и те же сценарии tests/skeleton/parity/*.json против каждого стека из реестра.
// Сервер и служебные команды — только командами адаптера (run.serve, run.migrate, run.qaUser, run.adminFirst).
// Сценарий без базы (db: false) идёт везде, где есть рантайм; с базой (db: true) — при AH_TEST_PG_URL, своя чистая база.
//
// Формат сценария (docs/arch/parity.md):
//   { name, db, only?: [стеки], csrf_field_by_stack?: { стек: поле }, setup?: ['migrate'|'qa_user'|'admin_first'],
//     server?: { start?: false, env?: {…}, unset?: [имена] }, steps: [шаг] }
//   шаг-запрос: { request: { method?, path?, path_by_stack?, on?: 'public'|'admin'|'ready', headers?, form?, csrf? },
//                 repeat?: n, save?: имя,
//                 expect: { status? | status_by_stack?, headers?: { имя: 'present'|'absent'|'re:…'|точно }, location?,
//                           body_has?: [], body_lacks?: [], json_keys?: [], same_body_as?: имя } }
//   шаг-команда: { cli: 'migrate.up'|'migrate.down'|'migrate.status'|'qaUser'|'adminFirst'|'serve', env?, unset?,
//                  expect: { code: число | 'nonzero', out_has?: [строки в выводе], out_has_by_stack?: { стек: [строки] } } }
//   Код выхода через `go run` — всегда 1 (go run не передаёт код программы): строгий отказ проверяется «nonzero» + текст.
//   Подстановки в path и form: {qa.login}, {qa.password}, {invite.path}.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stackReady } from '../helpers.mjs';
import {
  TEMPLATES_YAML, client, dbReady, freshDb, generatedEnv, hiddenField, installDeps, loadStacks, normalizeBody, projectFrom,
  runCmd, runtimeLack, startServer, yamlFor,
} from './lib.mjs';

const LONG = 20 * 60_000;
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'parity');
const SCENARIOS = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort()
  .map((f) => ({ file: f, ...JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')) }));
const STACKS = await loadStacks();

test('сценариев паритета 15–20, у каждого name, db и шаги; only — из известных стеков', () => {
  assert.ok(SCENARIOS.length >= 15 && SCENARIOS.length <= 20, String(SCENARIOS.length));
  for (const s of SCENARIOS) {
    assert.ok(s.name && typeof s.db === 'boolean' && Array.isArray(s.steps) && s.steps.length, s.file);
    for (const id of s.only ?? []) assert.ok(['go', 'python', 'php'].includes(id), `${s.file}: only ${id}`);
    for (const st of s.steps) assert.ok(st.request || st.cli, `${s.file}: шаг без request и cli`);
  }
  assert.ok(SCENARIOS.filter((s) => !s.db).length >= 8, 'без базы — не меньше восьми сценариев');
});

// ---- общий проект и сервер без базы на стек ------------------------------------------

const projects = new Map();
const temp = [];
const sharedStops = [];
// конец файла: сначала остановить общие серверы, потом удалить проекты (на Windows каталог работающего процесса не удаляется)
after(() => {
  for (const stop of sharedStops) stop();
  for (const d of temp) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch { /* временный каталог уберёт ОС */ }
  }
});

/** Проект стека: каркас + зависимости, один на весь файл (deps ставятся один раз). */
function projectOf(stack) {
  if (!projects.has(stack.id)) {
    const holder = { after: () => {} };
    const dir = projectFrom(holder, stack, yamlFor(stack.id, TEMPLATES_YAML));
    temp.push(dir);
    installDeps(dir, stack.adapter);
    projects.set(stack.id, { dir, generated: generatedEnv(stack.adapter), nodb: null });
  }
  return projects.get(stack.id);
}

// общий сервер живёт до конца файла: остановка — хуком файла, а не теста
const fileScope = { after: (fn) => sharedStops.push(fn) };

async function sharedServer(stack, p) {
  if (!p.nodb?.alive) p.nodb = await startServer(fileScope, p.dir, stack.adapter, { env: { NO_DATABASE: '1', ...p.generated } });
  return p.nodb;
}

// ---- исполнение ------------------------------------------------------------------------

const fill = (v, ctx) => String(v).replace(/\{(qa\.login|qa\.password|invite\.path)\}/g, (_, k) => {
  const val = { 'qa.login': ctx.qa?.login, 'qa.password': ctx.qa?.password, 'invite.path': ctx.invitePath }[k];
  assert.ok(val, `подстановка {${k}} пуста: нет нужного шага setup`);
  return val;
});

function checkHeaders(res, want, where) {
  for (const [name, rule] of Object.entries(want ?? {})) {
    const got = res.headers.get(name);
    if (rule === 'present') assert.ok(got, `${where}: нет заголовка ${name}`);
    else if (rule === 'absent') assert.equal(got, null, `${where}: лишний заголовок ${name}`);
    else if (String(rule).startsWith('re:')) assert.match(String(got ?? ''), new RegExp(rule.slice(3)), `${where}: заголовок ${name}`);
    else assert.equal(got, rule, `${where}: заголовок ${name}`);
  }
}

async function requestStep(st, ctx, where) {
  const { stack, srv, http, saved } = ctx;
  const rq = st.request;
  let url;
  if (rq.on === 'ready') {
    assert.ok(srv.ready, `${where}: у адаптера нет run.ready`);
    url = srv.ready;
  } else {
    const base = rq.on === 'admin' ? srv.admin : srv.base;
    assert.ok(base, `${where}: у стека нет служебного порта`);
    url = new URL(fill(rq.path_by_stack?.[stack.id] ?? rq.path ?? '/', ctx), base).toString();
  }
  const form = rq.form || rq.csrf ? Object.fromEntries(Object.entries(rq.form ?? {}).map(([k, v]) => [k, fill(v, ctx)])) : null;
  if (rq.csrf) {
    const field = ctx.scenario.csrf_field_by_stack?.[stack.id] ?? stack.csrfField ?? '_csrf';
    const token = hiddenField(http.state.last, field);
    assert.ok(token, `${where}: на последней странице нет скрытого поля ${field}`);
    form[field] = token;
  }
  const res = await http.request(url, { method: rq.method ?? 'GET', headers: rq.headers ?? {}, form });
  const ex = st.expect ?? {};
  const status = ex.status_by_stack?.[stack.id] ?? ex.status;
  if (status !== undefined) assert.equal(res.status, status, `${where}: код ответа\n${res.text.slice(0, 800)}`);
  checkHeaders(res, ex.headers, where);
  if (ex.location) {
    const loc = res.headers.get('location');
    assert.ok(loc, `${where}: нет Location`);
    assert.equal(new URL(loc, srv.base).pathname, ex.location, `${where}: Location`);
  }
  for (const s of ex.body_has ?? []) assert.ok(res.text.includes(s), `${where}: в теле нет ${s}`);
  for (const s of ex.body_lacks ?? []) assert.ok(!res.text.includes(s), `${where}: в теле есть ${s}`);
  if (ex.json_keys) {
    let body;
    try {
      body = JSON.parse(res.text);
    } catch {
      assert.fail(`${where}: ждали JSON, пришло: ${res.text.slice(0, 300)}`);
    }
    for (const k of ex.json_keys) assert.ok(k in body, `${where}: в JSON нет ${k}`);
  }
  if (ex.same_body_as) assert.equal(normalizeBody(res.text), saved.get(ex.same_body_as), `${where}: тело отличается от «${ex.same_body_as}»`);
  if (st.save) saved.set(st.save, normalizeBody(res.text));
}

/** Строки, которые должны быть в выводе шага-команды: общие out_has и свои out_has_by_stack[стек]. */
const wantOut = (st, id) => [...(st.expect.out_has ?? []), ...(st.expect.out_has_by_stack?.[id] ?? [])];
const codeOk = (want, got) => (want === 'nonzero' ? got !== 0 && got !== null : got === want);

async function cliStep(st, ctx, where) {
  const { stack, p, env } = ctx;
  const a = stack.adapter;
  const extra = { ...env, ...(st.env ?? {}) };
  if (st.cli === 'serve') {
    const srv = await startServer({ after: () => {} }, p.dir, a, { env: extra, unset: st.unset ?? [], waitHealth: false });
    const code = await Promise.race([srv.exited, new Promise((r) => setTimeout(() => r('timeout'), 90_000))]);
    srv.stop();
    assert.ok(code !== 'timeout', `${where}: сервер не вышел за 90 с`);
    assert.ok(codeOk(st.expect.code, code), `${where}: код ${code}, ждали ${st.expect.code}\n${srv.log.slice(-1500)}`);
    for (const s of wantOut(st, stack.id)) assert.ok(srv.log.includes(s), `${where}: в выводе нет «${s}»\n${srv.log.slice(-1500)}`);
    return;
  }
  const c = st.cli === 'adminFirst' ? a.run.adminFirst?.('boss') : st.cli.split('.').reduce((o, k) => o?.[k], a.run);
  assert.ok(c, `${where}: у адаптера нет команды ${st.cli}`);
  const r = runCmd(p.dir, a, c, { APP_ENV: 'dev', ...extra }, st.unset ?? []);
  assert.ok(codeOk(st.expect.code, r.code), `${where}: ${st.cli} — код ${r.code}, ждали ${st.expect.code}\n${r.out.slice(-1500)}`);
  for (const s of wantOut(st, stack.id)) assert.ok(r.out.includes(s), `${where}: в выводе нет «${s}»\n${r.out.slice(-1500)}`);
}

function setup(ctx, what) {
  const { stack, p, env } = ctx;
  const a = stack.adapter;
  const secrets = path.join(p.dir, 'secrets');
  const must = (c, name) => {
    const r = runCmd(p.dir, a, c, { APP_ENV: 'dev', ...env });
    assert.equal(r.code, 0, `setup ${name}: код ${r.code}\n${r.out.slice(-2000)}`);
  };
  for (const s of what ?? []) {
    if (s === 'migrate') must(a.run.migrate.up, 'migrate');
    if (s === 'qa_user') {
      fs.rmSync(path.join(secrets, 'qa-user.json'), { force: true });
      must(a.run.qaUser, 'qa_user');
      ctx.qa = JSON.parse(fs.readFileSync(path.join(secrets, 'qa-user.json'), 'utf8'));
    }
    if (s === 'admin_first') {
      fs.rmSync(path.join(secrets, 'first-admin.txt'), { force: true });
      must(a.run.adminFirst('boss'), 'admin_first');
      const link = fs.readFileSync(path.join(secrets, 'first-admin.txt'), 'utf8').trim();
      ctx.invitePath = new URL(link, 'http://x').pathname;
      assert.match(ctx.invitePath, /^\/invite\/[^/]+$/);
    }
  }
}

for (const stack of STACKS) {
  for (const sc of SCENARIOS) {
    if (sc.only && !sc.only.includes(stack.id)) continue;
    test(`parity [${stack.id}] ${sc.file.replace(/\.json$/, '')}: ${sc.name}`, { timeout: LONG }, async (t) => {
      if (!stackReady(t, stack.id, runtimeLack(stack))) return;
      if (sc.db && !dbReady(t)) return;
      const p = projectOf(stack);
      const env = sc.db ? { DATABASE_URL: freshDb(t, `par_${stack.id}`), ...p.generated } : { NO_DATABASE: '1', ...p.generated };
      const ctx = { stack, p, env, scenario: sc, saved: new Map(), http: client(), srv: null };
      setup(ctx, sc.setup);
      const needServer = sc.server?.start !== false && sc.steps.some((s) => s.request);
      if (needServer) {
        const custom = sc.db || sc.server;
        ctx.srv = custom
          ? await startServer(t, p.dir, stack.adapter, { env: { ...env, ...(sc.server?.env ?? {}) }, unset: sc.server?.unset ?? [] })
          : await sharedServer(stack, p);
      }
      for (const [i, st] of sc.steps.entries()) {
        const where = `${stack.id} ${sc.file} шаг ${i + 1}`;
        if (st.cli) await cliStep(st, ctx, where);
        else for (let k = 0; k < (st.repeat ?? 1); k += 1) await requestStep(st, ctx, `${where}${st.repeat ? ` (${k + 1}/${st.repeat})` : ''}`);
      }
    });
  }
}

// ---- отказы в prod называют причину текстом (не только код) -------------------------------------------

test('12: откат в prod — у каждого стека ожидаемый текст отказа (out_has_by_stack); 20: отказ create-qa в prod называет APP_ENV', () => {
  const s12 = SCENARIOS.find((s) => s.file.startsWith('12-'));
  const down = s12.steps.find((st) => st.cli === 'migrate.down' && st.env?.APP_ENV === 'prod');
  for (const id of ['go', 'python', 'php']) assert.ok(down.expect.out_has_by_stack?.[id]?.length, `12: нет out_has_by_stack.${id}`);
  const s20 = SCENARIOS.find((s) => s.file.startsWith('20-'));
  assert.ok(s20.steps[0].expect.out_has?.includes('APP_ENV'), '20: нет out_has APP_ENV');
});

test('out_has_by_stack: ожидаемый вывод = out_has + строки своего стека', () => {
  const st = { expect: { out_has: ['a'], out_has_by_stack: { go: ['b'], php: ['c'] } } };
  assert.deepEqual(wantOut(st, 'go'), ['a', 'b']);
  assert.deepEqual(wantOut(st, 'python'), ['a']);
});

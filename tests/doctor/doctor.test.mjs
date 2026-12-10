// Критерий 9: doctor с подставным exec и известными папками.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeExec, importRepo } from '../helpers.mjs';

const BOT = { backend: { language: 'go' }, frontend: { kind: 'none' }, storage: { type: 'none' } };
const WEB = {
  backend: { language: 'go' },
  frontend: { kind: 'templates', ui_types: ['admin'], design_system: { id: 'ah-base', version: '0.1.0' } },
  storage: { type: 'postgres', country: 'DE' },
};

const VERSIONS = {
  git: 'git version 2.45.1',
  node: 'v22.11.0',
  gh: 'gh version 2.60.0 (2026-10-01)',
  go: 'go version go1.24.1 linux/amd64',
  psql: 'psql (PostgreSQL) 16.4',
  chrome: 'Google Chrome 131.0.6778.85',
};

/** exec, где missing — список отсутствующих инструментов, override — подмена версии. */
function machine(missing = [], override = {}) {
  return fakeExec((cmd) => {
    const id = Object.keys(VERSIONS).find((k) => cmd === k || cmd.toLowerCase().includes(k));
    if (!id || missing.includes(id)) return 'ENOENT';
    return { code: 0, stdout: `${override[id] ?? VERSIONS[id]}\n` };
  });
}

async function doctor(manifest, { missing, override, platform = 'linux' } = {}) {
  const { runDoctor } = await importRepo('scripts/doctor.mjs');
  return runDoctor({ manifest, platform, exec: machine(missing, override), exists: () => false });
}

const ids = (r) => r.missing.map((m) => m.id);

test('всё на месте (бот) — ok, ничего не не хватает', async () => {
  const r = await doctor(BOT);
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  assert.deepEqual(r.missing, []);
});

test('всё на месте (экран + postgres) — ok', async () => {
  const r = await doctor(WEB);
  assert.equal(r.ok, true, JSON.stringify(r.missing));
});

for (const tool of ['git', 'gh', 'go']) {
  test(`нет ${tool} — не ok, есть команда установки`, async () => {
    const r = await doctor(BOT, { missing: [tool] });
    assert.equal(r.ok, false);
    assert.ok(ids(r).includes(tool), JSON.stringify(r.missing));
    const item = r.missing.find((m) => m.id === tool);
    assert.ok(Array.isArray(item.install) && item.install.length > 0);
  });
}

test('node старше 20 — не ok (id node)', async () => {
  const r = await doctor(BOT, { override: { node: 'v18.19.0' } });
  assert.equal(r.ok, false);
  assert.ok(ids(r).includes('node'));
});

test('команда установки зависит от ОС: win32 → winget, darwin → brew, linux → apt', async () => {
  for (const [platform, re] of [['win32', /winget/], ['darwin', /brew/], ['linux', /apt/]]) {
    const r = await doctor(BOT, { missing: ['git', 'gh'], platform });
    for (const m of r.missing) assert.match(m.install.join(' '), re, `${platform}: ${m.id}`);
  }
});

test('storage none — PostgreSQL не требуется', async () => {
  const r = await doctor(BOT, { missing: ['psql'] });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
});

test('storage postgres — нет psql → не ok', async () => {
  const r = await doctor(WEB, { missing: ['psql'] });
  assert.equal(r.ok, false);
  assert.ok(ids(r).includes('psql'));
});

test('frontend none — Chrome не требуется', async () => {
  const r = await doctor(BOT, { missing: ['chrome'] });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
});

test('frontend templates — нет Chrome → не ok', async () => {
  const r = await doctor(WEB, { missing: ['chrome'] });
  assert.equal(r.ok, false);
  assert.ok(ids(r).includes('chrome'));
});

test('в строках отчёта есть команда установки для ОС', async () => {
  const r = await doctor(BOT, { missing: ['gh'], platform: 'win32' });
  assert.ok(Array.isArray(r.lines));
  assert.ok(r.lines.some((l) => /winget/.test(l)), r.lines.join('\n'));
});

test('gh есть, но вход не выполнен (gh auth status ≠ 0) — не ok, подсказка gh auth login, не «не установлен»', async () => {
  const { runDoctor } = await importRepo('scripts/doctor.mjs');
  const exec = fakeExec((cmd, args) => {
    if (cmd.includes('gh') && args[0] === 'auth') return { code: 1, stderr: 'You are not logged into any GitHub hosts.' };
    const id = Object.keys(VERSIONS).find((k) => cmd === k || cmd.toLowerCase().includes(k));
    return id ? { code: 0, stdout: `${VERSIONS[id]}\n` } : 'ENOENT';
  });
  const r = await runDoctor({ manifest: BOT, platform: 'linux', exec, exists: () => false });
  assert.equal(r.ok, false);
  assert.equal(r.auth.gh, false);
  assert.ok(!ids(r).includes('gh'), 'gh установлен — в missing его быть не должно');
  assert.ok(r.lines.some((l) => /gh auth login/.test(l)), r.lines.join('\n'));
  assert.ok(exec.calls.some((c) => c.cmd.includes('gh') && c.args.join(' ') === 'auth status'));
});

test('gh вошёл — auth.gh true', async () => {
  const r = await doctor(BOT);
  assert.equal(r.auth.gh, true);
});

test('doctor --qa: Chrome запускается через playwright-core и читает метку data-qa', async () => {
  const { checkQaChrome } = await importRepo('scripts/doctor.mjs');
  const seen = [];
  const fakeLaunch = async (opts) => {
    seen.push(opts);
    let html = '';
    return {
      newPage: async () => ({
        setContent: async (h) => { html = h; },
        textContent: async () => (/>([^<]*)</.exec(html)?.[1] ?? null),
      }),
      close: async () => {},
    };
  };
  assert.deepEqual(await checkQaChrome(fakeLaunch), { ok: true });
  assert.equal(seen[0].channel, 'chrome');
  assert.equal(seen[0].headless, true);
  const fail = await checkQaChrome(async () => { throw new Error("Chromium distribution 'chrome' is not found\nдальше"); });
  assert.equal(fail.ok, false);
  assert.match(fail.why, /not found/);
});

// ---- итог fresh-env и install: вход в gh — подсказка, не провал установки ПО ----------------

test('fresh-env: ПО на месте, gh без входа — код 0, «Готово…» и отдельная подсказка gh auth login --web', async () => {
  const { freshEnvOutcome } = await importRepo('scripts/doctor.mjs');
  const r = freshEnvOutcome({ ok: false, missing: [], auth: { gh: false } }, 0);
  assert.equal(r.code, 0);
  assert.ok(r.lines.some((l) => /Готово/.test(l)), r.lines.join('\n'));
  assert.ok(r.lines.some((l) => /gh auth login --web/.test(l)), r.lines.join('\n'));
});

test('fresh-env: чего-то не хватает или команда упала — код 1, без «Готово»', async () => {
  const { freshEnvOutcome } = await importRepo('scripts/doctor.mjs');
  const miss = freshEnvOutcome({ ok: false, missing: [{ id: 'go' }], auth: { gh: true } }, 0);
  assert.equal(miss.code, 1);
  assert.ok(!miss.lines.some((l) => /Готово/.test(l)));
  assert.equal(freshEnvOutcome({ ok: true, missing: [], auth: { gh: true } }, 1).code, 1);
  assert.equal(freshEnvOutcome({ ok: true, missing: [], auth: { gh: true } }, 0).code, 0);
});

test('install: doctor без входа в gh — строка «[!!] войди в GitHub: gh auth login --web»', async () => {
  const { doctorSummary } = await importRepo('scripts/doctor.mjs');
  const rows = doctorSummary({ ok: false, missing: [], auth: { gh: false } });
  assert.ok(rows.some(([m, text]) => m === '!!' && text === 'войди в GitHub: gh auth login --web'), JSON.stringify(rows));
  assert.deepEqual(doctorSummary({ ok: true, missing: [], auth: { gh: true } }), [['ok', 'doctor: всё на месте']]);
  assert.ok(doctorSummary(null).some(([m]) => m === '!!'));
});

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

// ---- v2: {scripts}, check: probe, needs, PATH найденного рантайма -------------------------------------

test('{scripts} в команде установки → абсолютный путь scripts/ работающей копии (до шага 0.3 .harness/ нет)', async () => {
  const { runDoctor } = await importRepo('scripts/doctor.mjs');
  const scriptsDir = 'C:\\kit\\scripts';
  const r = await runDoctor({ manifest: WEB, platform: 'win32', exec: machine(['psql']), exists: () => false, env: {}, scriptsDir });
  const psql = r.missing.find((m) => m.id === 'psql');
  assert.ok(psql, JSON.stringify(r.missing));
  assert.ok(psql.install.every((c) => !c.includes('{scripts}')), psql.install.join(' '));
  assert.ok(psql.install.some((c) => c.includes('C:/kit/scripts/setup/pg-install.mjs') || c.includes('C:\\kit\\scripts/setup/pg-install.mjs')), psql.install.join(' '));
  assert.ok(r.lines.some((l) => l.includes('pg-install.mjs') && !l.includes('{scripts}')));
});

/** Адаптер с uv и python (probe, needs uv) — как у Python-стека. */
const UV_STACK = {
  id: 'python',
  doctor: [
    { id: 'uv', cmd: ['uv', '--version'], min: '0.13', install: { windows: ['winget install --id astral-sh.uv -e'], mac: ['brew install uv'], linux: ['node "{scripts}/setup/uv-install.mjs"'] } },
    { id: 'python', cmd: ['uv', 'python', 'find', '3.14'], check: 'probe', needs: 'uv', install: { windows: ['uv python install 3.14'], mac: ['uv python install 3.14'], linux: ['uv python install 3.14'] } },
  ],
};

function uvMachine({ uv = 'uv 0.13.2', probe = { code: 0, stdout: '/opt/uv/python/cpython-3.14/bin/python3\n' } } = {}) {
  return fakeExec((cmd, args) => {
    if (/uv/.test(cmd) && args[0] === 'python') return probe;
    if (/uv/.test(cmd)) return uv ? { code: 0, stdout: `${uv}\n` } : 'ENOENT';
    const id = Object.keys(VERSIONS).find((k) => cmd === k || cmd.toLowerCase().includes(k));
    return id ? { code: 0, stdout: `${VERSIONS[id]}\n` } : 'ENOENT';
  });
}

async function uvDoctor(exec, extra = {}) {
  const { runDoctor } = await importRepo('scripts/doctor.mjs');
  return runDoctor({ manifest: BOT, adapters: [UV_STACK], platform: 'linux', exec, exists: () => false, env: {}, ...extra });
}

test('probe: код 0 — есть, без разбора версии', async () => {
  const r = await uvDoctor(uvMachine());
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  assert.ok(r.found.some((f) => f.id === 'python'));
});

test('probe: код ≠ 0 — нет, причина — первая строка вывода', async () => {
  const r = await uvDoctor(uvMachine({ probe: { code: 2, stderr: 'error: No interpreter found for Python 3.14 in managed installations\nmore' } }));
  const py = r.missing.find((m) => m.id === 'python');
  assert.ok(py, JSON.stringify(r.missing));
  assert.equal(py.why, 'error: No interpreter found for Python 3.14 in managed installations');
  assert.deepEqual(py.install, ['uv python install 3.14']);
});

test('needs: нет uv — python в недостающих «сначала uv», проба не запускается', async () => {
  const exec = uvMachine({ uv: null });
  const r = await uvDoctor(exec);
  assert.deepEqual(r.missing.map((m) => m.id).filter((id) => ['uv', 'python'].includes(id)), ['uv', 'python']);
  assert.match(r.missing.find((m) => m.id === 'python').why, /сначала uv/);
  assert.equal(r.missing.find((m) => m.id === 'python').needs, 'uv');
  assert.ok(!exec.calls.some((c) => c.args[0] === 'python'), 'проба python без uv не нужна');
  assert.ok(r.missing.find((m) => m.id === 'uv').install[0].includes('/setup/uv-install.mjs'));
});

test('uv найден по известной папке — проба идёт с этой папкой в начале PATH', async () => {
  const exec = uvMachine();
  const home = '/srv/uvhome';
  const r = await uvDoctor(exec, { exists: (p) => p === `${home}/.local/bin/uv`, env: { HOME: home, PATH: '/usr/bin' } });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  const probe = exec.calls.find((c) => c.args[0] === 'python');
  const key = Object.keys(probe.opts.env ?? {}).find((k) => k.toLowerCase() === 'path');
  assert.ok(key, 'у пробы нет PATH');
  assert.ok(probe.opts.env[key].startsWith(`${home}/.local/bin`), probe.opts.env[key]);
});

test('orderByNeeds: требование ставится после того, от которого зависит', async () => {
  const { orderByNeeds } = await importRepo('scripts/doctor.mjs');
  const order = orderByNeeds([{ id: 'php-ext', needs: 'php' }, { id: 'python', needs: 'uv' }, { id: 'php' }, { id: 'uv' }]).map((m) => m.id);
  assert.ok(order.indexOf('uv') < order.indexOf('python'), order.join(','));
  assert.ok(order.indexOf('php') < order.indexOf('php-ext'), order.join(','));
  assert.equal(order.length, 4);
});

test('KNOWN переехал в lib/tools.mjs: uv и php с путями из спецификации, XAMPP не входит', async () => {
  const { KNOWN } = await importRepo('scripts/lib/tools.mjs');
  assert.ok(KNOWN.go && KNOWN.psql);
  assert.ok(KNOWN.uv.windows.some((p) => p.includes('WinGet\\Links\\uv.exe')));
  assert.ok(KNOWN.uv.linux.includes('~/.local/bin/uv'));
  assert.ok(KNOWN.php.windows.some((p) => p.includes('PHP.PHP.8.5_')));
  assert.ok(KNOWN.php.mac.includes('/opt/homebrew/opt/php@8.5/bin/php'));
  assert.ok(!JSON.stringify(KNOWN).toLowerCase().includes('xampp'));
});

// ---- свои скрипты харнесса в командах установки: без оболочки ----------------------------------------

test('installSpawn: node "{scripts}/…" — process.execPath с путём аргументом, без оболочки (метасимволы в пути не исполняются)', async () => {
  const { installSpawn } = await importRepo('scripts/doctor.mjs');
  const dir = 'D:\\kit\\a"b$(x)`y`%PATH%\\kit\\scripts';
  const s = installSpawn('node "{scripts}/setup/uv-install.mjs" --quiet', dir, '/usr/bin/node');
  assert.equal(s.shell, false);
  assert.equal(s.file, '/usr/bin/node');
  assert.equal(s.args.length, 2);
  assert.ok(s.args[0].startsWith(dir), s.args[0]);
  assert.match(s.args[0], /uv-install\.mjs$/);
  assert.equal(s.args[1], '--quiet');
  const w = installSpawn('winget install --id astral-sh.uv -e', dir);
  assert.equal(w.shell, true);
  assert.equal(w.file, 'winget install --id astral-sh.uv -e');
});

test('installSpawn: {scripts} в другой форме при пути с метасимволами — отказ, а не оболочка', async () => {
  const { installSpawn } = await importRepo('scripts/doctor.mjs');
  assert.throws(() => installSpawn('bash {scripts}/x.sh', '/tmp/a"b/scripts'), /метасимвол/);
  assert.equal(installSpawn('bash {scripts}/x.sh', '/opt/kit/scripts').shell, true);
});

test('runDoctor: у недостающего — spawn на каждую команду установки (fresh-env запускает их, а не строки)', async () => {
  const { runDoctor } = await importRepo('scripts/doctor.mjs');
  const r = await runDoctor({ manifest: WEB, platform: 'win32', exec: machine(['psql']), exists: () => false, env: {}, scriptsDir: 'C:\\kit\\scripts' });
  const psql = r.missing.find((m) => m.id === 'psql');
  assert.equal(psql.spawn.length, psql.install.length);
  assert.equal(psql.spawn[0].shell, false);
  assert.match(psql.spawn[0].args[0], /pg-install\.mjs$/);
});

test('fresh-env запускает команды через spawn из doctor, а не строкой в оболочке', async () => {
  const text = (await import('node:fs')).readFileSync(new URL('../../scripts/setup/fresh-env.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(text, /spawnSync\(c, \{ shell: true/);
  assert.match(text, /\.spawn\b/);
});

// ---- winget: без вопросов о соглашениях и только из источника winget --------------------------------

test('winget в адаптерах go и python и в pg-install — с --source winget и согласиями', async () => {
  const fs = await import('node:fs');
  for (const id of ['go', 'python']) {
    const a = (await importRepo(`scripts/stacks/${id}.mjs`)).default;
    for (const d of a.doctor) {
      for (const c of d.install?.windows ?? []) {
        if (!/^winget\b/.test(c)) continue;
        for (const f of ['--source winget', '--accept-source-agreements', '--accept-package-agreements']) assert.ok(c.includes(f), `${id}.${d.id}: ${c}`);
      }
    }
  }
  const pg = fs.readFileSync(new URL('../../scripts/setup/pg-install.mjs', import.meta.url), 'utf8');
  for (const f of ["'--source', 'winget'", "'--accept-source-agreements'", "'--accept-package-agreements'"]) assert.ok(pg.includes(f), f);
});

// ---- известная папка ниже min: doctor пробует PATH -----------------------------------------------------

test('uv в известной папке старый, в PATH новый — doctor принимает PATH и папку в PATH не ставит', async () => {
  const home = '/srv/uvhome';
  const known = `${home}/.local/bin/uv`;
  const exec = fakeExec((cmd, args) => {
    if (cmd === known) return { code: 0, stdout: 'uv 0.9.1\n' };
    if (cmd === 'uv' && args[0] === '--version') return { code: 0, stdout: 'uv 0.13.14\n' };
    if (cmd === 'uv' && args[0] === 'python') return { code: 0, stdout: '/usr/bin/python3.14\n' };
    if (cmd === known) return 'ENOENT';
    const id = Object.keys(VERSIONS).find((k) => cmd === k);
    return id ? { code: 0, stdout: `${VERSIONS[id]}\n` } : 'ENOENT';
  });
  const r = await uvDoctor(exec, { exists: (p) => p === known, env: { HOME: home, PATH: '/usr/bin' } });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  const uv = r.found.find((f) => f.id === 'uv');
  assert.equal(uv.version, '0.13.14');
  assert.equal(uv.path, null, 'принят uv из PATH, не из известной папки');
  const probe = exec.calls.find((c) => c.args[0] === 'python');
  const key = Object.keys(probe.opts.env ?? {}).find((k) => k.toLowerCase() === 'path');
  assert.ok(!key || !probe.opts.env[key].includes(`${home}/.local/bin`), 'старая папка не должна стоять в PATH пробы');
});

test('uv в известной папке старый и в PATH старый — недостающий «нужна версия»', async () => {
  const home = '/srv/uvhome';
  const known = `${home}/.local/bin/uv`;
  const exec = fakeExec((cmd) => {
    if (cmd === known || cmd === 'uv') return { code: 0, stdout: 'uv 0.9.1\n' };
    const id = Object.keys(VERSIONS).find((k) => cmd === k);
    return id ? { code: 0, stdout: `${VERSIONS[id]}\n` } : 'ENOENT';
  });
  const r = await uvDoctor(exec, { exists: (p) => p === known, env: { HOME: home, PATH: '/usr/bin' } });
  assert.match(r.missing.find((m) => m.id === 'uv')?.why ?? '', /нужна версия 0\.13/);
});

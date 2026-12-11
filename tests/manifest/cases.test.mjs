// Табличные случаи перекрёстных правил E*/W* (manifest.md §3) на объектах в коде.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, importRepo } from '../helpers.mjs';

const UI_TYPES = ['admin', 'dashboard', 'client-app', 'landing'];

/** Валидный бот без экрана и без предупреждений. */
function base() {
  return {
    schema_version: 1,
    harness: 'agent-harness',
    id: 'remind-bot',
    name: 'Напоминалка',
    description: 'Бот присылает напоминания по расписанию из таблицы.',
    owner: { name: 'Иван', contact: 'ivan@example.org' },
    repo: 'https://github.com/example/remind-bot',
    kit: 'mvp',
    scope: 'zadacha',
    backend: { language: 'go' },
    frontend: { kind: 'none' },
    storage: { type: 'none' },
    auth: 'service-token',
    languages: ['ru'],
    customer: { name: 'Мария', contact: 'maria@example.org' },
    acceptor: { name: 'Мария', contact: 'maria@example.org', role: 'заказчик' },
    hosting: { kind: 'local-demo', acceptance: 'local-demo' },
  };
}

const PRIVACY = {
  fields: ['login'],
  purpose: 'Вход сотрудников.',
  storage_country: 'DE',
  law: 'eu',
  retention: '1y',
  children_data: false,
};

function withPostgres(m) {
  m.storage = { type: 'postgres', country: 'DE' };
  m.privacy = { ...PRIVACY };
  return m;
}

function withScreen(m, ds = { id: 'ah-base', version: '0.1.0' }, ui = ['admin']) {
  m.frontend = { kind: 'templates', ui_types: ui, design_system: ds };
  m.design = { surface: 'html' };
  return m;
}

const codes = (list) => (list ?? []).map((e) => e.code);

async function validate(m, opts) {
  const { validateManifest } = await importRepo('scripts/lib/manifest.mjs');
  return validateManifest(m, opts);
}

function hasError(r, code) {
  assert.ok(codes(r.errors).includes(code), `ждали ${code}, получили ошибки [${codes(r.errors)}]`);
  assert.equal(r.ok, false);
}

function hasWarning(r, code) {
  assert.ok(codes(r.warnings).includes(code), `ждали ${code}, получили предупреждения [${codes(r.warnings)}]`);
}

test('база для таблицы валидна и без предупреждений', async () => {
  const r = await validate(base());
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(codes(r.warnings), []);
});

test('каждая ошибка — объект {code, message} с непустым сообщением', async () => {
  const m = base();
  m.auth = 'own-accounts';
  const r = await validate(m);
  for (const e of r.errors) {
    assert.match(e.code, /^E\d+$/);
    assert.ok(typeof e.message === 'string' && e.message.length > 0);
  }
});

const CASES = [
  ['E1: маркер иной', (m) => { m.harness = 'other'; }, 'E1'],
  ['E2: id с заглавными буквами', (m) => { m.id = 'Remind'; }, 'E2'],
  ['E2: нет languages', (m) => { delete m.languages; }, 'E2'],
  ['E3: own-accounts без postgres', (m) => { m.auth = 'own-accounts'; }, 'E3'],
  ['E4: templates без ui_types и дизайн-системы', (m) => { m.frontend = { kind: 'templates' }; m.design = { surface: 'html' }; }, 'E4'],
  ['E5: экрана нет, а ui_types есть', (m) => { m.frontend = { kind: 'none', ui_types: ['admin'] }; }, 'E5'],
  ['E6: дизайн-системы нет в каталоге', (m) => { withScreen(m, { id: 'no-such-ds', version: '1.0.0' }); }, 'E6'],
  ['E6: версии нет в каталоге', (m) => { withScreen(m, { id: 'ah-base', version: '999.0.0' }); }, 'E6'],
  ['E8: поверхность figma вне поставки', (m) => { withScreen(m); m.design.surface = 'figma'; }, 'E8'],
  ['E8: экран vite вне поставки', (m) => { withScreen(m); m.frontend.kind = 'vite'; m.frontend.framework = 'react'; }, 'E8'],
  ['E9: shared и go', (m) => { m.hosting = { kind: 'shared', acceptance: 'local-demo' }; }, 'E9'],
  ['E9: shared и python', (m) => { m.backend.language = 'python'; m.hosting = { kind: 'shared', acceptance: 'local-demo' }; }, 'E9'],
  ['E11: хост не https', (m) => { m.hosting = { kind: 'vps-ssh', acceptance: 'server' }; m.hosts = { prod: 'http://app.example.org' }; }, 'E11'],
  ['E12: postgres без privacy', (m) => { m.storage = { type: 'postgres', country: 'DE' }; }, 'E12'],
  ['E13: страна в privacy не совпадает', (m) => { withPostgres(m); m.privacy.storage_country = 'FR'; }, 'E13'],
  ['E14: framework при templates', (m) => { withScreen(m); m.frontend.framework = 'react'; }, 'E14'],
  ['E15: правило не из rules-index.json', (m) => { m.rules = { 'no-such-rule-xyz': { status: 'done' } }; }, 'E15'],
  ['E16: приёмка на сервере при local-demo', (m) => { m.hosting = { kind: 'local-demo', acceptance: 'server' }; }, 'E16'],
  ['E17: own-accounts с экраном без qa.login_path', (m) => { withPostgres(m); withScreen(m); m.auth = 'own-accounts'; }, 'E17'],
  ['E19: экран templates на двух языках (до 0.3)', (m) => { withScreen(m); m.languages = ['ru', 'en']; }, 'E19'],
];

for (const [name, mutate, code] of CASES) {
  test(name, async () => {
    const m = base();
    mutate(m);
    hasError(await validate(m), code);
  });
}

test('python и php — в поставке: без E8, в том числе с экраном и входом', async () => {
  for (const lang of ['python', 'php']) {
    const api = base();
    api.backend.language = lang;
    const r = await validate(api);
    assert.equal(r.ok, true, `${lang}: ${JSON.stringify(r.errors)}`);
    const web = withScreen(withPostgres(base()));
    web.backend.language = lang;
    web.auth = 'own-accounts';
    web.qa = { login_path: '/login' };
    const w = await validate(web);
    assert.equal(w.ok, true, `${lang} + templates: ${JSON.stringify(w.errors)}`);
  }
});

test('shared + php — без E9 (общий хостинг тянет только PHP); W3 называет версию 0.3', async () => {
  const m = base();
  m.backend.language = 'php';
  m.hosting = { kind: 'shared', acceptance: 'local-demo' };
  const r = await validate(m);
  assert.ok(!codes(r.errors).includes('E9'), JSON.stringify(r.errors));
  hasWarning(r, 'W3');
  assert.match(r.warnings.find((w) => w.code === 'W3').message, /0\.3/);
});

test('E8: сообщение называет версию дорожной карты (figma 1.0, vite 0.4)', async () => {
  const fig = withScreen(base());
  fig.design.surface = 'figma';
  const vite = withScreen(base());
  vite.frontend.kind = 'vite';
  vite.frontend.framework = 'react';
  for (const [m, ver] of [[fig, '1.0'], [vite, '0.4']]) {
    const r = await validate(m);
    const e = r.errors.find((x) => x.code === 'E8');
    assert.ok(e, 'нет E8');
    assert.ok(e.message.includes(ver), `в сообщении нет версии ${ver}: «${e.message}»`);
  }
});

test('E19: сообщение называет версию 0.3; без экрана два языка — валидно (влияют только на документы)', async () => {
  const screen = withScreen(base());
  screen.languages = ['ru', 'en'];
  const e = (await validate(screen)).errors.find((x) => x.code === 'E19');
  assert.ok(e, 'нет E19');
  assert.match(e.message, /0\.3/);
  assert.match(e.message, /перевод/);
  const none = base();
  none.languages = ['ru', 'en'];
  const r = await validate(none);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test('E10 только с --phase ≥ 7.0: vps-ssh без hosts.prod', async () => {
  const m = base();
  m.hosting = { kind: 'vps-ssh', acceptance: 'local-demo' };
  const without = await validate(m);
  assert.ok(!codes(without.errors).includes('E10'), 'без фазы E10 не должно быть');
  hasError(await validate(m, { phase: '7.0' }), 'E10');
});

test('E18: поля languages / customer / acceptor в design/profil.md — красный', async () => {
  for (const field of ['languages: [ru]', 'customer: Пётр', 'acceptor: Пётр']) {
    const r = await validate(base(), { profil: `# Профиль\n\nТон: дружелюбный.\n${field}\n` });
    hasError(r, 'E18');
  }
});

test('E18: profil.md без этих полей — зелёный', async () => {
  const r = await validate(base(), { profil: '# Профиль\n\nТон: дружелюбный.\nПродукт: напоминания.\n' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test('W1: приёмщик совпадает с автором, self не задан — предупреждение, не ошибка', async () => {
  const m = base();
  m.acceptor = { name: 'Иван', contact: 'ivan@example.org', role: 'заказчик' };
  const r = await validate(m);
  assert.equal(r.ok, true);
  hasWarning(r, 'W1');
});

test('W1 и по совпадению контакта при другом имени', async () => {
  const m = base();
  m.acceptor = { name: 'Ваня', contact: 'ivan@example.org', role: 'заказчик' };
  hasWarning(await validate(m), 'W1');
});

test('W2: self: true — предупреждение без W1', async () => {
  const m = base();
  m.acceptor = { name: 'Иван', contact: 'ivan@example.org', role: 'заказчик', self: true };
  const r = await validate(m);
  assert.equal(r.ok, true);
  hasWarning(r, 'W2');
  assert.ok(!codes(r.warnings).includes('W1'));
});

const WARN_CASES = [
  ['W3: paas', (m) => { m.hosting = { kind: 'paas', acceptance: 'local-demo' }; }, 'W3', undefined],
  ['W4: undecided на шаге 6.2', (m) => { m.hosting = { kind: 'undecided', acceptance: 'local-demo' }; }, 'W4', { phase: '6.2' }],
  ['W5: produkt без owner.backup', (m) => { m.scope = 'produkt'; m.kit = 'full'; }, 'W5', undefined],
  ['W6: данные детей', (m) => { withPostgres(m); m.privacy.children_data = true; }, 'W6', undefined],
  ['W7: mvp и produkt', (m) => { m.scope = 'produkt'; m.owner.backup = { name: 'Олег', contact: 'oleg@example.org' }; }, 'W7', undefined],
];

for (const [name, mutate, code, opts] of WARN_CASES) {
  test(name, async () => {
    const m = base();
    mutate(m);
    const r = await validate(m, opts);
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    hasWarning(r, code);
  });
}

test('W4 не появляется без --phase', async () => {
  const m = base();
  m.hosting = { kind: 'undecided', acceptance: 'local-demo' };
  const r = await validate(m);
  assert.ok(!codes(r.warnings).includes('W4'));
});

test('schema_version новее харнесса — ошибка «обнови харнесс»', async () => {
  const m = base();
  m.schema_version = 99;
  const r = await validate(m);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /обнови/i.test(e.message)), JSON.stringify(r.errors));
});

// ---- матрица дизайн-систем ----------------------------------------------

function catalog() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'schema', 'design-systems.json'), 'utf8'));
}

test('каталог дизайн-систем: ah-base по умолчанию, все ui_types, kind templates и vite', () => {
  const c = catalog();
  const ah = c['ah-base'];
  assert.ok(ah, 'нет ah-base');
  assert.ok(ah.versions.includes('0.1.0'), 'ah-base должна иметь версию 0.1.0');
  for (const u of UI_TYPES) assert.ok(ah.ui_types.includes(u), `ah-base не покрывает ${u}`);
  assert.ok(ah.kinds.includes('templates') && ah.kinds.includes('vite'));
});

test('каталог: carbon-wc и material-web для templates; ant и shadcn только vite+react', () => {
  const c = catalog();
  for (const id of ['carbon-wc', 'material-web']) {
    assert.ok(c[id], `нет ${id}`);
    assert.ok(c[id].kinds.includes('templates'), `${id} должна поддерживать templates`);
  }
  for (const id of ['ant', 'shadcn']) {
    assert.ok(c[id], `нет ${id}`);
    assert.deepEqual(c[id].kinds, ['vite'], `${id} — только vite`);
    assert.deepEqual(c[id].frameworks, ['react'], `${id} — только react`);
  }
});

test('матрица: templates + ah-base + все четыре типа экранов — без E6/E7', async () => {
  const m = withScreen(base(), { id: 'ah-base', version: '0.1.0' }, [...UI_TYPES]);
  const r = await validate(m);
  assert.ok(!codes(r.errors).some((c) => c === 'E6' || c === 'E7'), JSON.stringify(r.errors));
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

for (const id of ['carbon-wc', 'material-web']) {
  test(`матрица: templates + ${id} со своими типами экранов — без E6/E7`, async () => {
    const entry = catalog()[id];
    const m = withScreen(base(), { id, version: entry.versions[0] }, [entry.ui_types[0]]);
    const r = await validate(m);
    assert.equal(r.ok, true, JSON.stringify(r.errors));
  });
}

for (const id of ['ant', 'shadcn']) {
  test(`матрица: templates + ${id} — отказ (только vite+react)`, async () => {
    const entry = catalog()[id];
    const m = withScreen(base(), { id, version: entry.versions[0] }, ['admin']);
    const r = await validate(m);
    assert.equal(r.ok, false);
    assert.ok(codes(r.errors).some((c) => c === 'E6' || c === 'E7'), JSON.stringify(r.errors));
  });
}

test('E7: тип экрана, который дизайн-система не покрывает', async (t) => {
  const c = catalog();
  const gap = Object.entries(c)
    .filter(([, v]) => v.kinds.includes('templates'))
    .map(([id, v]) => [id, v, UI_TYPES.find((u) => !v.ui_types.includes(u))])
    .find(([, , missing]) => missing);
  if (!gap) {
    t.skip('в каталоге нет дизайн-системы для templates с пробелом в типах экранов');
    return;
  }
  const [id, v, missing] = gap;
  hasError(await validate(withScreen(base(), { id, version: v.versions[0] }, [missing])), 'E7');
});

test('схема манифеста: x-harness.supported — go, python, php; none, templates; html; schema_version 1; дорожная карта', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(ROOT, 'schema', 'project.schema.json'), 'utf8'));
  const x = schema['x-harness'];
  assert.ok(x, 'нет x-harness');
  assert.equal(x.schema_version, 1);
  assert.deepEqual(x.supported.backends, ['go', 'python', 'php']);
  assert.deepEqual(x.roadmap.backends, { go: '0.1', python: '0.2', php: '0.2' });
  assert.equal(x.roadmap.translations.templates, '0.3');
  assert.deepEqual([...x.supported.frontends].sort(), ['none', 'templates']);
  assert.deepEqual(x.supported.surfaces, ['html']);
});

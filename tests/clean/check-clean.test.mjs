// Критерий 1: dev/check-clean и allow.json.
// Слова словаря в этом файле литералами не пишутся: собираются из частей.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, gitInit, git, importRepo, parseJsonOut, run, tmpDir, writeFiles } from '../helpers.mjs';

const j = (...parts) => parts.join('');

const WORDS = [
  j('ai', 'plus'), j('ай', 'плюс'), j('ai', '_plus'), j('AI', 'PLUS_'), j('mini', 'app'), j('vibe', 'kit'),
  j('web', 'view'), j('flu', 'tter'), j('da', 'rt'), j('ui', 'kit'), j('Ap', 'Button'), j('tre', 'llo'),
  j('it.', 'ai', 'plus'), j('уче', 'ник'), j('роди', 'тел'), j('каз', 'ах'), j('l10n-', 'ru-', 'kk'),
  j('mobile', '-token'), j('E', 'RP'),
];

const USER_PATHS = [
  j('C:', '\\', 'Users', '\\', 'someone', '\\', 'project'),
  j('/', 'home', '/', 'someone', '/', 'project'),
  j('/', 'Users', '/', 'someone', '/', 'project'),
];

/** Мини-репо: все файлы добавлены в индекс git (check-clean смотрит git ls-files). */
function repo(t, files, allow) {
  const dir = tmpDir(t, 'ah-clean-');
  writeFiles(dir, { 'README.md': '# Чистый проект\n', ...files });
  if (allow) writeFiles(dir, { 'tests/clean/allow.json': JSON.stringify(allow, null, 2) });
  gitInit(dir);
  git(dir, 'add', '-A');
  return dir;
}

function clean(dir) {
  const r = run('scripts/dev/check-clean.mjs', ['--root', dir, '--json']);
  return { r, res: parseJsonOut(r, 'check-clean') };
}

test('чистое мини-репо — 0 находок, код 0', (t) => {
  const { r, res } = clean(repo(t, {}));
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(res.findings, []);
});

for (const word of WORDS) {
  test(`слово словаря (${word.length} букв, начало «${word.slice(0, 2)}») — находки ровно в одной строке файла`, (t) => {
    const { r, res } = clean(repo(t, { 'note.md': `# Заметка\n\nобычная строка\nздесь ${word} внутри\n` }));
    assert.equal(r.code, 1, r.out);
    const lines = new Set(res.findings.map((f) => `${f.file}:${f.line}`));
    assert.equal(lines.size, 1, JSON.stringify(res.findings));
    assert.equal(res.findings[0].file, 'note.md');
    assert.equal(res.findings[0].line, 4);
  });
}

test('регистр не учитывается (кроме трёхбуквенного слова)', (t) => {
  const { r } = clean(repo(t, { 'note.md': `${WORDS[0].toUpperCase()}\n` }));
  assert.equal(r.code, 1);
});

test('трёхбуквенное слово — только целым словом и с регистром', (t) => {
  const { r, res } = clean(repo(t, { 'note.md': `${j('e', 'rp')} и ${j('E', 'RPX')} и ${j('x', 'E', 'RP')}\n` }));
  assert.equal(r.code, 0, JSON.stringify(res.findings));
});

for (const p of USER_PATHS) {
  test(`абсолютный путь пользователя (${p.slice(0, 6)}…) — красный`, (t) => {
    const { r, res } = clean(repo(t, { 'run.md': `Запуск из ${p}\n` }));
    assert.equal(r.code, 1, r.out);
    assert.equal(res.findings[0].file, 'run.md');
  });
}

test('IP-адрес — красный; 127.0.0.1, 0.0.0.0 и документационные — нет', (t) => {
  const bad = clean(repo(t, { 'hosts.md': `сервер ${j('10', '.20', '.30', '.40')}\n` }));
  assert.equal(bad.r.code, 1, bad.r.out);
  const ok = clean(repo(t, { 'hosts.md': `адреса 127.0.0.1, 0.0.0.0, ${j('192', '.0', '.2', '.10')}, ${j('203', '.0', '.113', '.7')}\n` }));
  assert.equal(ok.r.code, 0, JSON.stringify(ok.res.findings));
});

test('сегмент пути с запрещённым именем папки — находка', (t) => {
  const banned = j('con', 'tracts');
  const { r } = clean(repo(t, { [`${banned}/x.md`]: '# x\n' }));
  assert.equal(r.code, 1, r.out);
});

test('allow.json с причиной — файл пропускается', (t) => {
  const { r } = clean(repo(t, { 'quote.md': `цитата: ${WORDS[9]}\n` }, { 'quote.md': 'цитата словаря для проверки' }));
  assert.equal(r.code, 0, r.out);
});

test('allow.json с маской каталога — файлы под ней пропускаются', (t) => {
  const { r } = clean(repo(t, { 'legacy/a.md': `${WORDS[9]}\n`, 'legacy/b/c.md': `${WORDS[4]}\n` }, { 'legacy/**': 'перенос старых имён' }));
  assert.equal(r.code, 0, r.out);
});

test('allow.json без причины (пустая строка) — запись не действует', (t) => {
  const { r } = clean(repo(t, { 'quote.md': `цитата: ${WORDS[9]}\n` }, { 'quote.md': '' }));
  assert.equal(r.code, 1, r.out);
});

test('CHANGELOG.md не проверяется', (t) => {
  const { r } = clean(repo(t, { 'CHANGELOG.md': `# 0.1.0\n\nпереезд с ${WORDS[5]}\n` }));
  assert.equal(r.code, 0, r.out);
});

// ---- сам репозиторий -----------------------------------------------------------

const ALLOW = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'clean', 'allow.json'), 'utf8'));

test('allow.json: у каждой записи есть причина', () => {
  for (const [p, reason] of Object.entries(ALLOW)) {
    assert.ok(typeof reason === 'string' && reason.trim().length > 0, `нет причины у ${p}`);
  }
});

test('allow.json: каждый путь (не маска) существует и содержит слово словаря', async () => {
  const { findIssues } = await importRepo('scripts/dev/check-clean.mjs');
  for (const p of Object.keys(ALLOW)) {
    if (p.includes('*') || p === 'CHANGELOG.md') continue;
    const file = path.join(ROOT, ...p.split('/'));
    assert.ok(fs.existsSync(file), `нет файла ${p}`);
    const issues = findIssues(fs.readFileSync(file, 'utf8'), p);
    assert.ok(issues.length > 0, `запись ${p} лишняя: слов словаря нет`);
  }
});

test('сам репозиторий: 0 находок вне CHANGELOG.md и allow.json', () => {
  const r = run('scripts/dev/check-clean.mjs');
  assert.equal(r.code, 0, r.out);
});

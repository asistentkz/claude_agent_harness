// Критерий 11 (публичная часть): trace-check — запись на каждый файл и свежий TRACE.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, gitInit, importRepo, run, tmpDir, writeFiles } from '../helpers.mjs';

const TRACE = {
  version: '0.1.0',
  files: {
    'README.md': { mode: 'new' },
    'scripts/a.mjs': { mode: 'adapted', from: 'K:scripts/lib.mjs' },
    'trace.json': { mode: 'new' },
    'TRACE.md': { mode: 'new' },
  },
};

async function render(trace) {
  const { renderTraceMd } = await importRepo('scripts/lib/trace.mjs');
  return renderTraceMd(trace);
}

/** Мини-репо со всеми файлами в индексе git и свежим TRACE.md. */
async function repo(t, { trace = TRACE, extra = {}, staleMd = false } = {}) {
  const dir = tmpDir(t, 'ah-trace-');
  let md = await render(trace);
  if (staleMd) md += '\nлишняя строка\n';
  writeFiles(dir, {
    'README.md': '# Харнесс\n',
    'scripts/a.mjs': 'export const a = 1;\n',
    'trace.json': `${JSON.stringify(trace, null, 2)}\n`,
    'TRACE.md': md,
    ...extra,
  });
  gitInit(dir);
  git(dir, 'add', '-A');
  return dir;
}

const check = (dir) => run('scripts/dev/trace-check.mjs', ['--public', '--root', dir]);

test('renderTraceMd детерминирован и упоминает каждый файл', async () => {
  const a = await render(TRACE);
  const b = await render(JSON.parse(JSON.stringify(TRACE)));
  assert.equal(a, b);
  for (const f of Object.keys(TRACE.files)) assert.ok(a.includes(f), `в TRACE.md нет ${f}`);
});

test('чистый случай — код 0', async (t) => {
  const r = check(await repo(t));
  assert.equal(r.code, 0, r.out);
});

test('файл без записи в trace.json — красный с именем файла', async (t) => {
  const r = check(await repo(t, { extra: { 'scripts/b.mjs': 'export const b = 2;\n' } }));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /scripts\/b\.mjs/);
});

test('устаревший TRACE.md — красный с указанием TRACE.md', async (t) => {
  const r = check(await repo(t, { staleMd: true }));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /TRACE\.md/);
});

test('запись на файл, которого нет в git ls-files, — красный', async (t) => {
  const trace = { ...TRACE, files: { ...TRACE.files, 'scripts/gone.mjs': { mode: 'new' } } };
  const r = check(await repo(t, { trace }));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /gone\.mjs/);
});

test('в публичном режиме источники не нужны (нет каталогов K/D/C — не ошибка)', async (t) => {
  const dir = await repo(t);
  assert.ok(!fs.existsSync(path.join(dir, 'sources')));
  assert.equal(check(dir).code, 0);
});

test('trace-gen: каркасы backend-python и backend-php — ветка по образцу backend-go; без файла в источнике — new', async () => {
  const { candidates, entryFor } = await importRepo('scripts/dev/trace-gen.mjs');
  for (const lang of ['go', 'python', 'php']) {
    assert.deepEqual(candidates(`templates/backend-${lang}/README.md`), ['K:templates/project/backend/README.md'], lang);
  }
  const lists = { K: new Set(['templates/project/backend/README.md']) };
  assert.deepEqual(entryFor('templates/backend-python/README.md', lists), { mode: 'adapted', from: 'K:templates/project/backend/README.md' });
  assert.deepEqual(entryFor('templates/backend-php/app/Models/User.php', lists), { mode: 'new' });
});

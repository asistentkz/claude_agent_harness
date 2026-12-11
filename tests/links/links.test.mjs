// Критерий 2: check-links на мини-дереве и на самом репо.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, tmpDir, writeFiles } from '../helpers.mjs';

const RULES_INDEX = JSON.stringify({
  schema_version: 1,
  source: 'schema/RULES.md',
  rules: [{ id: 'no-secrets-in-code', exempt_allowed: false }],
}, null, 2);

function tree(t, overrides = {}) {
  const dir = tmpDir(t, 'ah-links-');
  writeFiles(dir, {
    'README.md': '# Харнесс\n\nСм. [документ](docs/ok.md) и [раздел](docs/ok.md#razdel).\n',
    'docs/ok.md': '# Документ\n\n## Razdel\n\nТекст.\n',
    'schema/rules-index.json': RULES_INDEX,
    'schema/RULES.md': '# Правила\n\n## no-secrets-in-code\n\nСекреты не живут в коде.\n',
    'scripts/x.mjs': "report.error('похоже на ключ', { rule: 'no-secrets-in-code' });\n",
    ...overrides,
  });
  return dir;
}

const links = (dir) => run('scripts/check-links.mjs', ['--root', dir]);

test('чистое мини-дерево — 0 битых, код 0', (t) => {
  const r = links(tree(t));
  assert.equal(r.code, 0, r.out);
});

test('битая относительная ссылка в .md — красный с именем файла', (t) => {
  const r = links(tree(t, { 'docs/bad.md': '# Плохо\n\n[нет такого](missing.md)\n' }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /bad\.md/);
});

test('битый якорь — красный с именем файла', (t) => {
  const r = links(tree(t, { 'docs/anchor.md': '# Якорь\n\n[раздел](ok.md#net-takogo)\n' }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /anchor\.md/);
});

test("rule: 'id' в .mjs, которого нет ни в rules-index.json, ни в RULES.md — красный", (t) => {
  const r = links(tree(t, { 'scripts/y.mjs': "report.error('x', { rule: 'no-such-rule' });\n" }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /y\.mjs/);
  assert.match(r.out, /no-such-rule/);
});

test("rule: 'id' есть в rules-index.json, но без записи в schema/RULES.md — красный", (t) => {
  const index = JSON.stringify({
    schema_version: 1,
    source: 'schema/RULES.md',
    rules: [{ id: 'no-secrets-in-code', exempt_allowed: false }, { id: 'only-in-index', exempt_allowed: false }],
  });
  const r = links(tree(t, {
    'schema/rules-index.json': index,
    'scripts/z.mjs': "report.error('x', { rule: 'only-in-index' });\n",
  }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /only-in-index/);
});

test('страница в корне: битая ссылка на файл и битый якорь — красный, рабочие — зелёный', (t) => {
  const page = (body) => `<!doctype html><body><h2 id="est">Есть</h2>${body}</body>`;
  const ok = links(tree(t, { 'SHEMA.html': page('<a href="docs/ok.md">док</a> <a href="#est">к разделу</a> <a href="https://example.com">внешняя</a>') }));
  assert.equal(ok.code, 0, ok.out);
  const badFile = links(tree(t, { 'SHEMA.html': page('<a href="docs/net.md">нет</a>') }));
  assert.equal(badFile.code, 1, badFile.out);
  assert.match(badFile.out, /SHEMA\.html/);
  const badAnchor = links(tree(t, { 'SHEMA.html': page('<a href="#net-takogo">нет</a>') }));
  assert.equal(badAnchor.code, 1, badAnchor.out);
  assert.match(badAnchor.out, /net-takogo/);
});

test('сам репозиторий — 0 битых ссылок', () => {
  const r = run('scripts/check-links.mjs');
  assert.equal(r.code, 0, r.out);
});

test('проект: ссылка .harness/… из CLAUDE.md ведёт в копию .harness/ проекта', (t) => {
  const ok = links(tree(t, { 'CLAUDE.md': '# Правила\n\n[порядок](.harness/process/00-flow.md)\n', '.harness/process/00-flow.md': '# Порядок\n' }));
  assert.equal(ok.code, 0, ok.out);
  const bad = links(tree(t, { 'CLAUDE.md': '# Правила\n\n[порядок](.harness/process/net.md)\n', '.harness/process/00-flow.md': '# Порядок\n' }));
  assert.equal(bad.code, 1, bad.out);
});

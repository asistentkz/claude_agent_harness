// ui-lint: маскирование кода шаблона по ui.syntax (go, jinja, blade) — длина и строки сохраняются,
// поэтому номера строк в замечаниях верны, а код шаблона не принимается за разметку или зашитый текст.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importRepo, tmpDir, writeFiles } from '../helpers.mjs';

const { maskTemplate, lintMarkup, uiLint } = await importRepo('scripts/ui-lint.mjs');
const { Report } = await importRepo('scripts/lib/report.mjs');

function same(text, syntax) {
  const m = maskTemplate(text, syntax);
  assert.equal(m.length, text.length, 'длина изменилась');
  assert.deepEqual(m.split('\n').map((l) => l.length), text.split('\n').map((l) => l.length), 'строки изменились');
  return m;
}

const lint = (text, where = 'web/templates/pages/x.html', syntax = 'go', opts = {}) => lintMarkup(text, where, { syntax, ...opts }, new Report('t'));

test('go: {{ }} маскируется, разметка остаётся', () => {
  const m = same('<p>{{ .User.Login }}</p>\n<a href="{{.URL}}" data-qa="a">', 'go');
  assert.doesNotMatch(m, /User|URL/);
  assert.match(m, /<p>\s+<\/p>/);
  assert.match(m, /data-qa="a"/);
});

test('jinja: {{ }}, {% %}, {# #} маскируются; многострочный блок сохраняет строки', () => {
  const src = '{# <button>старое</button>\n#}\n{% if n > 1 %}<b>{{ n }}</b>{% endif %}\n<button>x</button>';
  const m = same(src, 'jinja');
  assert.doesNotMatch(m, /старое|endif|n > 1/);
  const r = lint(src, 'web/templates/pages/x.html', 'jinja');
  const btn = r.errors.filter((e) => /без data-qa/.test(e.message));
  assert.equal(btn.length, 1, JSON.stringify(r.errors));
  assert.match(btn[0].where, /:4$/, 'номер строки — после маски тот же');
});

test('blade: {{-- --}}, {!! !!}, {{ }}, @php…@endphp, @директива(…) со сбалансированными скобками', () => {
  const src = [
    '{{-- <button>в комментарии</button> --}}',
    "@if ($count > 1 && in_array($x, ['a', '(b)']))",
    '<p>{{ $user->login }} {!! $html !!}</p>',
    '@endif',
    "@php $tag = '<a href=\"x\">'; @endphp",
    "@include('partials.row', ['cells' => fn () => [1, 2]])",
    '@csrf',
    '<p>почта: user@example.org</p>',
  ].join('\n');
  const m = same(src, 'blade');
  for (const gone of ['в комментарии', '$count', '$user', '$html', '$tag', 'partials.row', '@csrf', '@endif']) {
    assert.ok(!m.includes(gone), `не замаскировано: ${gone}`);
  }
  assert.match(m, /user@example\.org/, 'адрес почты — не директива');
  const r = lint(`<main data-qa="screen_x">\n${src}\n</main>`, 'resources/views/pages/x.blade.php', 'blade');
  assert.deepEqual(r.errors, [], JSON.stringify(r.errors));
});

test('несбалансированная скобка директивы не съедает файл до конца', () => {
  const src = '@if ($a\n<button>x</button>';
  const m = same(src, 'blade');
  assert.match(m, /<button>x<\/button>/);
});

test('несколько языков: код шаблона — не «зашитый текст» (jinja и blade), настоящий текст ловится', () => {
  const multi = { multiLang: true };
  assert.deepEqual(lint('<main data-qa="screen_a"><h1>{{ _("Вход") }}</h1></main>', 'web/templates/pages/a.html', 'jinja', multi).errors, []);
  assert.deepEqual(lint("<main data-qa=\"screen_a\"><h1>@lang('auth.title')</h1></main>", 'resources/views/pages/a.blade.php', 'blade', multi).errors, []);
  const bad = lint('<main data-qa="screen_a"><h1>Вход</h1></main>', 'web/templates/pages/a.html', 'jinja', multi);
  assert.ok(bad.errors.some((e) => /зашитый текст/.test(e.message)));
});

test('uiLint берёт синтаксис из адаптера: страницы blade и jinja проверяются, partials — без метки экрана', (t) => {
  const dir = tmpDir(t);
  writeFiles(dir, {
    'backend/resources/views/pages/login.blade.php': '<main data-qa="screen_login">\n{{-- <button> --}}\n@csrf\n<button data-qa="login_submit">Войти</button>\n</main>\n',
    'backend/resources/views/layout.blade.php': '<html>@yield(\'content\')</html>\n',
    'backend/resources/views/pages/bad.blade.php': '<main>\n<button>x</button>\n</main>\n',
  });
  const blade = {
    id: 'templates', root: 'backend', code: { ext: ['.php'], skip: [] },
    ui: { ext: ['.blade.php'], pages: 'resources/views/**/*.blade.php', syntax: 'blade' },
  };
  const r = uiLint(dir, [blade], { languages: ['ru'] }, new Report('t'));
  const where = r.errors.map((e) => e.where).sort();
  assert.ok(where.every((w) => w.includes('bad.blade.php')), JSON.stringify(r.errors));
  assert.ok(where.some((w) => w.endsWith('bad.blade.php:2')), JSON.stringify(r.errors));
});

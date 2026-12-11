// secret-scan (запасной поиск): сильные шаблоны без исключений, исключения — по найденному значению (M6).
// Образцы ключей собираются в рантайме, чтобы в репо не лежало строк, похожих на секрет.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importRepo, tmpDir, writeFiles } from '../helpers.mjs';

const { scanSecrets } = await importRepo('scripts/secret-scan.mjs');
const { Report } = await importRepo('scripts/lib/report.mjs');

const AKIA = `AKIA${'Q'.repeat(16)}`;
const GH_PAT = `github_pat_${'A1b2'.repeat(8)}`;
const JWT = `ey${'J'.repeat(12)}.${'k'.repeat(12)}.${'s'.repeat(12)}`;
const SK = `sk-${'z'.repeat(24)}`;

function scan(t, files) {
  const dir = tmpDir(t, 'ah-secret-');
  writeFiles(dir, { '.gitignore': '.env\n', ...files });
  return scanSecrets(dir, new Report('t'));
}

test('сильный шаблон ловится, даже если в строке есть example/placeholder', (t) => {
  const r = scan(t, {
    'a.go': `// example key: ${AKIA}\n`,
    'b.mjs': `const placeholder = '${GH_PAT}';\n`,
    'c.md': `sample token ${JWT}\n`,
    'd.ts': `const dummy = "${SK}";\n`,
  });
  assert.deepEqual(r.errors.map((e) => e.where).sort(), ['a.go:1', 'b.mjs:1', 'c.md:1', 'd.ts:1']);
});

test('слабый шаблон: исключение по значению, а не по соседнему слову в строке', (t) => {
  const r = scan(t, {
    'ok.go': 'password = "changeme-please"\n',
    'bad.go': `const example = 1; password = "${'Rq7'.repeat(4)}"\n`,
  });
  assert.deepEqual(r.errors.map((e) => e.where), ['bad.go:1']);
});

test('строка подключения с <пароль> в значении — образец, не секрет', (t) => {
  const r = scan(t, { 'README.md': 'DATABASE_URL=postgres://app:<пароль>@db.example.org:5432/app\n' });
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
});

test('значение — имя метки поля с тем же словом (login_password у password), а не пароль', (t) => {
  const r = scan(t, {
    'labels.mjs': "export const POLYA = { login: 'login_username', password: 'login_password', submit: 'login_submit' };\n",
    'key.ts': "const fields = { api_key: 'settings_api_key' };\n",
  });
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
});

test('пароль-строка без слова ключа, с цифрами или регистром — по-прежнему находка', (t) => {
  const r = scan(t, {
    'entropy.mjs': `const cfg = { password: '${'Rq7'.repeat(4)}' };\n`,
    'words.mjs': "const cfg = { password: 'correct_horse_battery' };\n",
    'digits.mjs': "const cfg = { password: 'login_password1' };\n",
    'upper.mjs': "const cfg = { password: 'Login_Password' };\n",
    'same-line.mjs': `const f = { password: 'login_password', token: '${'Rq7'.repeat(4)}' };\n`,
  });
  assert.deepEqual(r.errors.map((e) => e.where).sort(), ['digits.mjs:1', 'entropy.mjs:1', 'same-line.mjs:1', 'upper.mjs:1', 'words.mjs:1']);
});

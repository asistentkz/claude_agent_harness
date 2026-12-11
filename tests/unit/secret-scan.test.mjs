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

test('тесты Python и PHP: слабые образцы (пароль значением) — фикстура, сильные — находка', (t) => {
  const pw = `password = "${'Rq7'.repeat(4)}"\n`;
  const r = scan(t, {
    'backend/tests/auth/test_service.py': pw,
    'backend/app/auth/service_test.py': pw,
    'backend/tests/Feature/LoginTest.php': `$password = '${'Rq7'.repeat(4)}';\n`,
    'backend/app/test_helpers_key.py': `KEY = "${AKIA}"\n`,
    'backend/app/auth/service.py': pw,
  });
  assert.deepEqual(r.errors.map((e) => e.where).sort(), ['backend/app/auth/service.py:1', 'backend/app/test_helpers_key.py:1']);
});

test('служебные каталоги Python и PHP не сканируются: кеши линтеров, .tools, storage/framework, bootstrap/cache', (t) => {
  const leak = `KEY = "${AKIA}"\n`;
  const r = scan(t, {
    'backend/.ruff_cache/a.json': leak,
    'backend/.mypy_cache/b.json': leak,
    'backend/.pytest_cache/c.txt': leak,
    'backend/.phpunit.cache/d.json': leak,
    'backend/.tools/composer.json': leak,
    'backend/storage/framework/views/e.php': leak,
    'backend/bootstrap/cache/f.php': leak,
    'backend/storage/app/keep.txt': leak,
  });
  assert.deepEqual(r.errors.map((e) => e.where), ['backend/storage/app/keep.txt:1']);
});

test('skip — glob-и от корня проекта (code.skip адаптеров) не сканируются', (t) => {
  const dir = tmpDir(t, 'ah-secret-');
  writeFiles(dir, { '.gitignore': '.env\n', 'backend/vendor2/x/a.php': `$k = "${AKIA}";\n`, 'backend/app/a.php': `$k = "${AKIA}";\n` });
  const r = scanSecrets(dir, new Report('t'), { skip: ['backend/vendor2/**'] });
  assert.deepEqual(r.errors.map((e) => e.where), ['backend/app/a.php:1']);
});

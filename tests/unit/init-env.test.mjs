// init-env: объектная форма env.generated ({ name, bytes, encoding, prefix }), значения не печатаются.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { importRepo, makeProject, readText, run } from '../helpers.mjs';

const { generatedSpec, generateValue } = await importRepo('scripts/init-env.mjs');

test('строка — 32 байта hex без префикса', () => {
  assert.deepEqual(generatedSpec('SESSION_SECRET'), { name: 'SESSION_SECRET', bytes: 32, encoding: 'hex', prefix: '' });
  const v = generateValue('SESSION_SECRET');
  assert.match(v, /^[0-9a-f]{64}$/);
});

test('объект { name, bytes, encoding: base64, prefix } — ключ Laravel вида base64:…', () => {
  const g = { name: 'APP_KEY', bytes: 32, encoding: 'base64', prefix: 'base64:' };
  assert.deepEqual(generatedSpec(g), g);
  const v = generateValue(g);
  assert.match(v, /^base64:[A-Za-z0-9+/]{43}=$/);
  assert.equal(Buffer.from(v.slice('base64:'.length), 'base64').length, 32);
});

test('объект с умолчаниями: только name — как строка', () => {
  assert.deepEqual(generatedSpec({ name: 'X' }), { name: 'X', bytes: 32, encoding: 'hex', prefix: '' });
});

test('значения случайны: два вызова различаются', () => {
  assert.notEqual(generateValue('A'), generateValue('A'));
});

test('generateValue: источник случайности подменяется (детерминизм в тесте)', () => {
  const rand = (n) => Buffer.alloc(n, 0xab);
  assert.equal(generateValue({ name: 'K', bytes: 16, encoding: 'hex', prefix: 'k-' }, rand), `k-${'ab'.repeat(16)}`);
});

test('init-env в проекте go без базы: SESSION_SECRET и NO_DATABASE записаны, значение не напечатано', (t) => {
  const dir = makeProject(t);
  const r = run('scripts/init-env.mjs', [], { cwd: dir });
  assert.equal(r.code, 0, r.out);
  const env = readText(path.join(dir, '.env'));
  const secret = /^SESSION_SECRET=([0-9a-f]{64})$/m.exec(env)?.[1];
  assert.ok(secret, env);
  assert.match(env, /^NO_DATABASE=1$/m);
  assert.doesNotMatch(env, /^DATABASE_URL=/m, 'без базы DATABASE_URL не порождается');
  assert.ok(!r.out.includes(secret), 'значение секрета в выводе');
  assert.match(r.out, /значения не показываются/);
  const check = run('scripts/init-env.mjs', ['--check'], { cwd: dir });
  assert.equal(check.code, 0, check.out);
  assert.match(check.out, /\[ok\] SESSION_SECRET/);
  assert.ok(fs.existsSync(path.join(dir, '.env')));
});

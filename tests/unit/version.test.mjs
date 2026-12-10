// Критерий 16: версия 0.1.0 и журнал.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers.mjs';

test('KIT_VERSION = 0.1.0', () => {
  assert.equal(fs.readFileSync(path.join(ROOT, 'KIT_VERSION'), 'utf8').trim(), '0.1.0');
});

test('первая версионная запись CHANGELOG.md — 0.1.0', () => {
  const text = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const first = /^#+\s*\[?(\d+\.\d+\.\d+)/m.exec(text);
  assert.ok(first, 'в CHANGELOG.md нет версионного заголовка');
  assert.equal(first[1], '0.1.0');
});

test('версия совпадает с trace.json.version', () => {
  const trace = JSON.parse(fs.readFileSync(path.join(ROOT, 'trace.json'), 'utf8'));
  assert.equal(trace.version, '0.1.0');
});

// Критерий 16: версия одна во всех местах — KIT_VERSION, первая запись CHANGELOG.md, trace.json.
// Номер поднимает сборка выпуска; тест держит согласованность, а не конкретное число.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers.mjs';

const KIT = fs.readFileSync(path.join(ROOT, 'KIT_VERSION'), 'utf8').trim();

test('KIT_VERSION — semver x.y.z', () => {
  assert.match(KIT, /^\d+\.\d+\.\d+$/);
});

test('первая версионная запись CHANGELOG.md — KIT_VERSION', () => {
  const text = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const first = /^#+\s*\[?(\d+\.\d+\.\d+)/m.exec(text);
  assert.ok(first, 'в CHANGELOG.md нет версионного заголовка');
  assert.equal(first[1], KIT);
});

test('версия совпадает с trace.json.version', () => {
  const trace = JSON.parse(fs.readFileSync(path.join(ROOT, 'trace.json'), 'utf8'));
  assert.equal(trace.version, KIT);
});

// Исключения аудита (security-exceptions.yaml): дата added не может быть в будущем (L3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importRepo, tmpDir, writeFiles } from '../helpers.mjs';

const { loadExceptions } = await importRepo('scripts/check/audit.mjs');
const NOW = new Date('2026-12-10T12:00:00Z');

function exceptions(t, added, expires) {
  const dir = tmpDir(t, 'ah-audit-');
  writeFiles(dir, {
    'security-exceptions.yaml': `- id: GO-2026-0001\n  package: example.org/lib\n  reason: исправления нет\n  owner: Иван\n  added: ${added}\n  expires: ${expires}\n`,
  });
  return loadExceptions(dir, NOW);
}

test('added в будущем — исключение не принимается', async (t) => {
  const { valid, problems } = await exceptions(t, '2027-01-01', '2027-01-20');
  assert.equal(valid.length, 0);
  assert.match(problems.join('\n'), /в будущем/);
});

test('added сегодня и срок до 30 дней — исключение действует', async (t) => {
  const { valid, problems } = await exceptions(t, '2026-12-10', '2027-01-05');
  assert.deepEqual(problems, []);
  assert.equal(valid.length, 1);
});

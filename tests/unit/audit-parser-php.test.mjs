// Разбор composer audit --locked --format=json (адаптер php): записанные выводы Composer 2.11.4 —
// чисто, находка (guzzlehttp/psr7 1.8.0) и нет сети (прокси на закрытый порт). Без сети и без PHP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importRepo } from '../helpers.mjs';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'composer-audit');
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
const { parseComposerAudit } = await importRepo('scripts/stacks/php.mjs');
const php = (await importRepo('scripts/stacks/php.mjs')).default;

// ah-check отдаёт разбору stdout и stderr одной строкой
const joined = (stdout, stderr = '') => `${stdout}${stderr ? `\n${stderr}` : ''}`;

test('чисто: advisories пустой массив, код 0 → находок нет', () => {
  assert.deepEqual(parseComposerAudit(joined(read('clean.out')), 0), { network: true, findings: [] });
});

test('находка: шесть уведомлений по guzzlehttp/psr7 с id, CVE, уровнем и ссылкой; предупреждение в stderr не мешает', () => {
  const warn = '\u001b[30;43mComposer could not detect the root package version, defaulting to \'1.0.0\'.\u001b[39;49m';
  const r = parseComposerAudit(joined(read('finding.out'), warn), 1);
  assert.equal(r.network, true);
  assert.equal(r.failed, undefined);
  assert.equal(r.findings.length, 6);
  for (const f of r.findings) {
    assert.match(f.id, /^PKSA-/);
    assert.equal(f.package, 'guzzlehttp/psr7');
    assert.match(f.url, /^https:\/\//);
  }
  const first = r.findings.find((f) => f.id === 'PKSA-vznr-tgp9-fd7d');
  assert.equal(first.cve, 'CVE-2026-59882');
  assert.equal(first.severity, 'medium');
  assert.equal(first.affected, '<2.12.3');
});

test('нет сети: curl error, код 100, JSON нет → network: false (warn «не проверено»)', () => {
  assert.deepEqual(parseComposerAudit(joined('', read('offline.err')), 100), { network: false, findings: [] });
});

test('сбой не из-за сети и без JSON → failed', () => {
  const r = parseComposerAudit('\n  The lock file is not up to date with the latest changes in composer.json.\n', 1);
  assert.equal(r.failed, true);
  assert.equal(r.network, true);
});

test('брошенные пакеты (abandoned) — не уязвимость; advisories объектом с объектами внутри — тоже читается', () => {
  const out = JSON.stringify({ advisories: { 'a/b': { 0: { advisoryId: 'PKSA-1', packageName: 'a/b', severity: 'high' } } }, abandoned: { 'c/d': null } });
  assert.deepEqual(parseComposerAudit(out, 1).findings, [{ id: 'PKSA-1', package: 'a/b', severity: 'high' }]);
});

test('адаптер подключает именно этот разбор к шагу audit', () => {
  assert.equal(php.steps.audit.parse, parseComposerAudit);
  assert.equal(php.steps.audit.network, true);
  assert.deepEqual(php.steps.audit.args.slice(-3), ['audit', '--locked', '--format=json']);
});

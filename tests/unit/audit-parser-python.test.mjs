// Разбор pip-audit (python.mjs parsePipAudit) на записанных выводах: чисто, находка с исправлением, без исправления,
// нет сети. Выводы — настоящие запуски pip-audit 2.10.1 (описания уязвимостей укорочены), fixtures/pip-audit/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importRepo, tmpDir } from '../helpers.mjs';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'pip-audit');
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');
const { parsePipAudit } = await importRepo('scripts/stacks/python.mjs');
const { judgeAudit } = await importRepo('scripts/check/audit.mjs');

test('pip-audit: чисто (и пакет проекта со skip_reason) — сеть есть, находок нет', () => {
  assert.deepEqual(parsePipAudit(read('clean.out'), 0), { network: true, findings: [] });
});

test('pip-audit: находки с исправлением — по одной на id, fixed — младшая версия с исправлением', () => {
  const r = parsePipAudit(read('fixed.out'), 1);
  assert.equal(r.network, true);
  assert.equal(r.failed, undefined);
  const ids = r.findings.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, 'повтор id в выводе pip-audit — одна находка');
  assert.ok(r.findings.length >= 3);
  for (const f of r.findings) {
    assert.equal(f.package, 'jinja2');
    assert.match(f.fixed, /^3\.1\.[56]$/);
    assert.equal(f.url, `https://osv.dev/vulnerability/${f.id}`);
  }
  assert.ok(r.findings.find((f) => f.id === 'PYSEC-2026-1471').aliases.includes('CVE-2025-27516'));
});

test('pip-audit: уязвимость без исправления — находка без fixed', () => {
  const r = parsePipAudit(read('no-fix.out'), 1);
  const nofix = r.findings.find((f) => f.id === 'PYSEC-2026-1325');
  assert.ok(nofix);
  assert.equal(nofix.package, 'ecdsa');
  assert.equal('fixed' in nofix, false);
  assert.equal(r.findings.filter((f) => f.id === 'PYSEC-2026-1325').length, 1);
});

test('pip-audit: нет сети (трасса requests без JSON) — network: false', () => {
  assert.deepEqual(parsePipAudit(read('no-network.out'), 1), { network: false, findings: [] });
  assert.deepEqual(parsePipAudit("requests.exceptions.ConnectionError: Failed to resolve 'pypi.org'\n", 1), { network: false, findings: [] });
});

test('pip-audit не запустился (нет в окружении) — failed, не «нет сети»', () => {
  assert.deepEqual(parsePipAudit('error: Failed to spawn: `pip-audit`\n  Caused by: program not found\n', 2), { network: true, findings: [], failed: true });
  assert.deepEqual(parsePipAudit('', 0), { network: true, findings: [] });
});

test('вердикт ядра по находкам pip-audit: исправление — «обнови до», без исправления — решить с человеком', async (t) => {
  const root = tmpDir(t);
  const fixed = await judgeAudit(parsePipAudit(read('fixed.out'), 1), { root });
  assert.ok(fixed.every((v) => v.status === 'red'));
  assert.ok(fixed.some((v) => /обнови jinja2 до 3\.1\.\d/.test(v.message)));
  const nofix = await judgeAudit(parsePipAudit(read('no-fix.out'), 1), { root });
  assert.ok(nofix.some((v) => /PYSEC-2026-1325 в ecdsa: исправления нет/.test(v.message)));
  const offline = await judgeAudit(parsePipAudit(read('no-network.out'), 1), { root });
  assert.deepEqual(offline, [{ status: 'warn', message: 'не проверено (нет сети)' }]);
  const clean = await judgeAudit(parsePipAudit(read('clean.out'), 0), { root });
  assert.deepEqual(clean.map((v) => v.status), ['ok']);
});

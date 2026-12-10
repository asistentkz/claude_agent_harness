// Критерий 15 (гигиена) и критерий 8 (install.sh).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, hasTool } from '../helpers.mjs';

test('.gitattributes содержит строку «* text=auto eol=lf»', () => {
  const file = path.join(ROOT, '.gitattributes');
  assert.ok(fs.existsSync(file), 'нет .gitattributes');
  assert.ok(fs.readFileSync(file, 'utf8').split(/\r?\n/).some((l) => l.trim() === '* text=auto eol=lf'));
});

test('ни один скрипт, процесс или скилл не вызывает make', () => {
  const hits = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const name of fs.readdirSync(d)) {
      if (['node_modules', '.git'].includes(name)) continue;
      const full = path.join(d, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (/\.(mjs|md|sh|ps1|ya?ml)$/.test(name)) {
        const text = fs.readFileSync(full, 'utf8');
        if (/(^|[\s`'"(])make\s+[a-z][\w-]*(\s|$|`)/m.test(text) && !/Makefile не обязателен/.test(text)) hits.push(path.relative(ROOT, full));
      }
    }
  };
  for (const d of ['scripts', 'process', 'skills', 'hooks', 'templates']) walk(path.join(ROOT, d));
  assert.deepEqual(hits, []);
});

test('shellcheck install.sh — 0 замечаний', (t) => {
  if (!hasTool('shellcheck')) {
    t.skip('не проверено: нет shellcheck');
    return;
  }
  const r = spawnSync('shellcheck', [path.join(ROOT, 'install.sh')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

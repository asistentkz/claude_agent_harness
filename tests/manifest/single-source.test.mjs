// Критерий 14: языки, заказчик и приёмщик живут только в project.yaml.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, makeProject, parseJsonOut, run } from '../helpers.mjs';

for (const field of ['languages', 'customer', 'acceptor']) {
  test(`design/profil.md с полем ${field} → validate-manifest красный (E18)`, (t) => {
    const dir = makeProject(t, { 'design/profil.md': `# Профиль\n\nТон: спокойный.\n${field}: значение\n` });
    const r = run('scripts/validate-manifest.mjs', [path.join(dir, 'project.yaml'), '--json'], { cwd: dir });
    const res = parseJsonOut(r, 'validate-manifest');
    assert.equal(r.code, 1);
    assert.ok(res.errors.some((e) => e.code === 'E18'), JSON.stringify(res.errors));
  });
}

test('design/profil.md без этих полей → зелёный', (t) => {
  const dir = makeProject(t, { 'design/profil.md': '# Профиль\n\nТон: спокойный.\nПродукт: напоминания.\n' });
  const r = run('scripts/validate-manifest.mjs', [path.join(dir, 'project.yaml'), '--json'], { cwd: dir });
  const res = parseJsonOut(r, 'validate-manifest');
  assert.equal(r.code, 0, JSON.stringify(res.errors));
  assert.equal(res.ok, true);
});

test('в templates/ поля languages / customer / acceptor не встречаются вне project.yaml', () => {
  const dir = path.join(ROOT, 'templates');
  assert.ok(fs.existsSync(dir), 'нет каталога templates/');
  const bad = [];
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const full = path.join(d, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (/\.(md|ya?ml)$/.test(name) && name !== 'project.yaml') {
        const text = fs.readFileSync(full, 'utf8');
        if (/^\s*(languages|customer|acceptor)\s*:/m.test(text)) bad.push(path.relative(ROOT, full));
      }
    }
  };
  walk(dir);
  assert.deepEqual(bad, []);
});

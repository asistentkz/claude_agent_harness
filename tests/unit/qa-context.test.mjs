// qa/context.mjs: боевой хост сравнивается по имени хоста; qa-run: незаполненная ловушка — «нужен человек».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { ROOT, importRepo, makeProject, readText, run } from '../helpers.mjs';

const YAML = readText(path.join(ROOT, 'tests', 'manifest', 'fixtures', 'valid-templates-admin-accounts.yaml'));
const TRAP = readText(path.join(ROOT, 'templates', 'project', 'qa', '_lovushka.json'));

test('hostnameOf: схема дописывается, регистр, порт и путь не мешают', async () => {
  const { hostnameOf } = await importRepo('scripts/qa/context.mjs');
  assert.equal(hostnameOf('https://Todo.Example.org/'), 'todo.example.org');
  assert.equal(hostnameOf('todo.example.org'), 'todo.example.org');
  assert.equal(hostnameOf('http://todo.example.org:8080/path?q=1'), 'todo.example.org');
  assert.equal(hostnameOf(''), null);
});

test('qa-run --host с боевым адресом в другой записи (без схемы, порт, путь) — отказ', (t) => {
  const dir = makeProject(t, { 'qa/_lovushka.json': TRAP }, YAML);
  for (const host of ['todo.example.org', 'https://TODO.example.org:443/login']) {
    const r = run('scripts/qa-run.mjs', ['--host', host], { cwd: dir });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /боевой адрес/);
  }
});

test('qa-run: в ловушке осталась заготовка screen_ЗАМЕНИ — «не настроена, нужен человек», не «нет веры»', (t) => {
  const dir = makeProject(t, { 'qa/_lovushka.json': TRAP }, YAML);
  const r = run('scripts/qa-run.mjs', ['--host', 'http://127.0.0.1:9'], { cwd: dir });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /не настроена — нужен человек/);
  assert.doesNotMatch(r.out, /прогону нет веры\.$/m);
});

test('ловушка: заглушка ищется только в селекторах plan — метки заменены, комментарий _zachem остался → настроена', async () => {
  const { zaglushkaVLovushke } = await importRepo('scripts/qa/plan-check.mjs');
  const trap = JSON.parse(TRAP);
  assert.equal(zaglushkaVLovushke(trap), true, 'заготовка из templates — не настроена');
  const done = JSON.parse(TRAP.replaceAll('#screen_ЗАМЕНИ', '#screen_home'));
  assert.match(JSON.stringify(done._zachem), /ЗАМЕНИ/, 'комментарий в _zachem остаётся');
  assert.equal(zaglushkaVLovushke(done), false);
});

test('qa-run: метки ловушки заменены, в _zachem слово осталось — прогон идёт дальше проверки ловушки', (t) => {
  const dir = makeProject(t, { 'qa/_lovushka.json': TRAP.replaceAll('#screen_ЗАМЕНИ', '#screen_home') }, YAML);
  const r = run('scripts/qa-run.mjs', ['--host', 'http://127.0.0.1:9'], { cwd: dir, timeout: 180_000 });
  assert.doesNotMatch(r.out, /не настроена — нужен человек/);
  assert.match(r.out, /Прогон QA:/);
});

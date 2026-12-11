// sync-to-project: копия templates/design в .harness/, CLAUDE.md проекта, хук pre-commit, заготовка ловушки QA,
// зависимости .harness/scripts по хешу package-lock.json (installer.md §5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_YAML_GO_NONE, ROOT, git, loadYaml, makeProject, readText, run, sha256, tmpDir, writeFiles } from '../helpers.mjs';

const TEMPLATES_YAML = readText(path.join(ROOT, 'tests', 'manifest', 'fixtures', 'valid-templates-admin-accounts.yaml'));
const HOOK_SRC = readText(path.join(ROOT, 'hooks', 'pre-commit-gitleaks'));

/** Окружение без глобального и системного конфига git: хуки машины и core.hooksPath не мешают. */
function cleanEnv(t) {
  const dir = tmpDir(t, 'ah-gitcfg-');
  const cfg = path.join(dir, 'gitconfig');
  fs.writeFileSync(cfg, '');
  return { ...process.env, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' };
}

const LOCK_HASH = sha256(path.join(ROOT, 'scripts', 'package-lock.json'));

/** Зависимости копии «уже стоят» с текущим хешем lock-файла: тесты не ходят в npm. */
function seedDeps(dir, hash = LOCK_HASH) {
  writeFiles(dir, { '.harness/scripts/node_modules/.keep': '', '.harness/.deps-hash': `${hash}\n` });
}

function project(t, yaml, { gitRepo = true, deps = true } = {}) {
  const dir = makeProject(t, {}, yaml);
  if (gitRepo) git(dir, 'init', '-q', '-b', 'main');
  if (deps) seedDeps(dir);
  return dir;
}

function sync(t, dir, env = cleanEnv(t)) {
  return run('scripts/sync-to-project.mjs', [dir], { cwd: dir, env, timeout: 300_000 });
}

test('sync-to-project: templates/design копируется в .harness/templates/design', (t) => {
  const dir = project(t, TEMPLATES_YAML);
  const r = sync(t, dir);
  assert.equal(r.code, 0, r.out);
  for (const n of fs.readdirSync(path.join(ROOT, 'templates', 'design'))) {
    const to = path.join(dir, '.harness', 'templates', 'design', n);
    assert.ok(fs.existsSync(to), `нет .harness/templates/design/${n}`);
    assert.equal(readText(to), readText(path.join(ROOT, 'templates', 'design', n)));
  }
});

test('sync-to-project: ставит .git/hooks/pre-commit из hooks/pre-commit-gitleaks, повтор — без изменений', (t) => {
  const dir = project(t, PROJECT_YAML_GO_NONE);
  const r = sync(t, dir);
  assert.equal(r.code, 0, r.out);
  const hook = path.join(dir, '.git', 'hooks', 'pre-commit');
  assert.ok(fs.existsSync(hook), `хук не поставлен\n${r.out}`);
  assert.equal(readText(hook), HOOK_SRC);
  if (process.platform !== 'win32') assert.ok(fs.statSync(hook).mode & 0o100, 'хук должен быть исполняемым');
  assert.match(r.out, /pre-commit: поставлен/);
  const again = sync(t, dir);
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /pre-commit: без изменений/);
});

test('sync-to-project: чужой pre-commit не перезаписывается, код 1', (t) => {
  const dir = project(t, PROJECT_YAML_GO_NONE);
  const hook = path.join(dir, '.git', 'hooks', 'pre-commit');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\necho чужой\n');
  const r = sync(t, dir);
  assert.equal(r.code, 1, r.out);
  assert.equal(readText(hook), '#!/bin/sh\necho чужой\n');
  assert.match(r.out, /чужой хук/);
});

test('sync-to-project: без git — подсказка, а не падение', (t) => {
  const dir = project(t, PROJECT_YAML_GO_NONE, { gitRepo: false });
  const r = sync(t, dir);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /pre-commit: не git-репозиторий/);
});

test('sync-to-project: заготовка qa/_lovushka.json при экране, не трогает существующую, без экрана не кладёт', (t) => {
  const withUi = project(t, TEMPLATES_YAML);
  assert.equal(sync(t, withUi).code, 0);
  const trap = path.join(withUi, 'qa', '_lovushka.json');
  assert.equal(readText(trap), readText(path.join(ROOT, 'templates', 'project', 'qa', '_lovushka.json')));
  fs.writeFileSync(trap, '{"pravil":"chelovek"}\n');
  assert.equal(sync(t, withUi).code, 0);
  assert.equal(readText(trap), '{"pravil":"chelovek"}\n');

  const noUi = project(t, PROJECT_YAML_GO_NONE);
  assert.equal(sync(t, noUi).code, 0);
  assert.ok(!fs.existsSync(path.join(noUi, 'qa', '_lovushka.json')));
});

// ---- CLAUDE.md проекта -----------------------------------------------------

const BEGIN = '<!-- agent-harness: начало блока';
const END = '<!-- agent-harness: конец блока -->';
const count = (text, sub) => text.split(sub).length - 1;

test('sync-to-project: CLAUDE.md создаётся с шестью правилами харнесса дословно и картой, без абсолютных путей', (t) => {
  const dir = project(t, PROJECT_YAML_GO_NONE.replace('kit: mvp', 'kit: full'));
  const r = sync(t, dir);
  assert.equal(r.code, 0, r.out);
  const text = readText(path.join(dir, 'CLAUDE.md'));
  assert.match(text, /## Шесть правил, которые не обсуждаются/);
  assert.match(text, /Вердикт скрипта не пересматривается/);
  assert.match(text, /Человек не набирает команд и не принимает технических решений/);
  assert.match(text, /\.harness\/process\/00-flow\.md/);
  assert.match(text, /\/ah-flow/);
  assert.match(text, /\]\(\.harness\/process\/11-sekrety\.md\)/, 'ссылки правил ведут в .harness/');
  assert.doesNotMatch(text, /Маршрут MVP/);
  assert.ok(!text.includes(ROOT) && !/[A-Za-z]:[\\/]/.test(text), 'в CLAUDE.md проекта абсолютный путь');
  assert.equal(count(text, BEGIN), 1);
  assert.equal(count(text, END), 1);
  const links = run('scripts/check-links.mjs', ['--root', dir]);
  assert.doesNotMatch(links.out, /CLAUDE\.md:/, `битые ссылки в CLAUDE.md проекта:\n${links.out}`);
});

test('sync-to-project: повтор не дублирует блок, чужой текст выше и ниже маркеров сохранён', (t) => {
  const dir = project(t, PROJECT_YAML_GO_NONE);
  writeFiles(dir, { 'CLAUDE.md': '# Мои заметки\n\nНе трогать этот абзац.\n' });
  assert.equal(sync(t, dir).code, 0);
  let text = readText(path.join(dir, 'CLAUDE.md'));
  assert.ok(text.startsWith('# Мои заметки\n\nНе трогать этот абзац.\n'), text.slice(0, 200));
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), `${text}\n## Хвост от человека\n`);
  const again = sync(t, dir);
  assert.equal(again.code, 0, again.out);
  text = readText(path.join(dir, 'CLAUDE.md'));
  assert.equal(count(text, BEGIN), 1, 'блок продублирован');
  assert.match(text, /Не трогать этот абзац/);
  assert.match(text, /## Хвост от человека/);
  const third = sync(t, dir);
  assert.match(third.out, /CLAUDE\.md: без изменений/);
});

test('sync-to-project: блок внутри маркеров перегенерируется (правка руками пропадает)', (t) => {
  const dir = project(t, PROJECT_YAML_GO_NONE);
  assert.equal(sync(t, dir).code, 0);
  const file = path.join(dir, 'CLAUDE.md');
  fs.writeFileSync(file, readText(file).replace('Вердикт скрипта не пересматривается', 'Вердикт можно обсудить'));
  assert.equal(sync(t, dir).code, 0);
  assert.match(readText(file), /Вердикт скрипта не пересматривается/);
  assert.doesNotMatch(readText(file), /Вердикт можно обсудить/);
});

test('sync-to-project: при kit: mvp в блоке — правила MVP и маршрут .harness/mvp/process/00-flow.md', (t) => {
  const dir = project(t, PROJECT_YAML_GO_NONE);
  assert.equal(sync(t, dir).code, 0);
  const text = readText(path.join(dir, 'CLAUDE.md'));
  assert.match(text, /## Маршрут MVP/);
  assert.match(text, /\.harness\/mvp\/process\/00-flow\.md/);
  assert.match(text, /Чего в MVP нельзя/);
  assert.match(text, /\]\(\.harness\/guides\/own-db\.md\)/, 'ссылка ../guides из mvp/CLAUDE.md ведёт в .harness/guides');
  const links = run('scripts/check-links.mjs', ['--root', dir]);
  assert.doesNotMatch(links.out, /CLAUDE\.md:/, `битые ссылки в CLAUDE.md проекта:\n${links.out}`);
});

// ---- зависимости .harness/scripts ---------------------------------------------

/** Подставной npm: пишет метку в cwd и выходит с 0. */
function fakeNpmEnv(t) {
  const bin = tmpDir(t, 'ah-fakenpm-');
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(bin, 'npm.cmd'), '@echo off\r\necho fake npm %*\r\necho called> npm-called.txt\r\nexit /b 0\r\n');
  } else {
    fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\necho fake npm "$@"\necho called > npm-called.txt\nexit 0\n', { mode: 0o755 });
  }
  const env = cleanEnv(t);
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  env[key] = `${bin}${path.delimiter}${env[key]}`;
  return env;
}

test('sync-to-project: сменился package-lock.json — npm ci сам, хеш записан; повтор — без npm', (t) => {
  const dir = project(t, PROJECT_YAML_GO_NONE, { deps: false });
  seedDeps(dir, 'старый-хеш');
  const env = fakeNpmEnv(t);
  const r = sync(t, dir, env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /поставлены \(сменился package-lock\.json\)/);
  assert.ok(fs.existsSync(path.join(dir, '.harness', 'scripts', 'npm-called.txt')), 'npm ci не вызывался');
  assert.equal(readText(path.join(dir, '.harness', '.deps-hash')).trim(), LOCK_HASH);
  const again = sync(t, dir, env);
  assert.match(again.out, /зависимости \.harness\/scripts: без изменений/);
  assert.ok(fs.existsSync(path.join(dir, '.harness', '.deps-hash')), '.deps-hash удалён зеркалированием');
});

test('sync-to-project: нет node_modules — npm ci сам', (t) => {
  const dir = project(t, PROJECT_YAML_GO_NONE, { deps: false });
  const r = sync(t, dir, fakeNpmEnv(t));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /поставлены \(их не было\)/);
});

// ---- ah-check.yml и разрешения стека ---------------------------------------------

const API_PG_YAML = readText(path.join(ROOT, 'tests', 'manifest', 'fixtures', 'valid-api-postgres-token.yaml'));

test('sync-to-project: ah-check.yml при postgres задаёт DATABASE_URL и TEST_DATABASE_URL (шаг testdb в CI), сервис postgres', (t) => {
  const YAML = loadYaml();
  const dir = project(t, API_PG_YAML);
  assert.equal(sync(t, dir).code, 0);
  const wf = YAML.parse(readText(path.join(dir, '.github', 'workflows', 'ah-check.yml')));
  const env = wf.jobs.check.env;
  assert.equal(env.APP_ENV, 'test');
  assert.ok(env.DATABASE_URL.startsWith('postgres://'));
  assert.equal(env.TEST_DATABASE_URL, env.DATABASE_URL);
  assert.ok(wf.jobs.check.services.postgres);
  const noDb = project(t, PROJECT_YAML_GO_NONE);
  assert.equal(sync(t, noDb).code, 0);
  const wf2 = YAML.parse(readText(path.join(noDb, '.github', 'workflows', 'ah-check.yml')));
  assert.equal(wf2.jobs.check.env.NO_DATABASE, '1');
  assert.equal(wf2.jobs.check.env.TEST_DATABASE_URL, undefined);
});

test('sync-to-project: разрешения стека приходят из адаптера (go), шаблон их не держит', (t) => {
  const dir = project(t, PROJECT_YAML_GO_NONE);
  assert.equal(sync(t, dir).code, 0);
  const allow = JSON.parse(readText(path.join(dir, '.claude', 'settings.json'))).permissions.allow;
  for (const p of ['Bash(go test:*)', 'Bash(gofmt:*)', 'Bash(go tool -modfile=tools/go.mod:*)', 'Bash(node .harness/scripts/ah-check.mjs:*)']) {
    assert.ok(allow.includes(p), `нет ${p}`);
  }
});

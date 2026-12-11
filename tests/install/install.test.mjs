// Критерий 7: install.mjs на поддельном ~/.claude рядом с чужим китом и общим конфигом.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, hashTree, readText, run, sha256, tmpDir, writeFiles } from '../helpers.mjs';

const OUR = /^(skills\/ah-[^/]+\/|agents\/ah-[^/]+\.md$|output-styles\/ah-prostymi-slovami\.md$|agent-harness\/|agent-harness\.json$|settings\.json(\.ah-backup-.*)?$)/;
const BACKUP = /^settings\.json\.ah-backup-\d{8}-\d{6}$/;
const OUR_CMD = /agent-harness\/hooks\/ah-[^/"]+\.mjs"?\s*$/;

/** settings.json по образцу чужого кита и общего конфига; плюс устаревшая запись харнесса. */
function foreignSettings(home) {
  const stale = `node "${path.join(home, '.claude', 'agent-harness', 'hooks').split(path.sep).join('/')}/ah-old-hook.mjs"`;
  return {
    model: 'opus',
    env: { EXAMPLE_FLAG: '1' },
    permissions: { allow: ['Bash(git status:*)'], deny: ['Read(**/.env)'] },
    outputStyle: 'plain-first',
    hooks: {
      PreToolUse: [
        { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'bash "/opt/shared-config/hooks/block-credentials.sh"' }] },
        { matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell', hooks: [{ type: 'command', command: 'node "$OTHER_KIT_HOME/hooks/pre-tool-use-guard.mjs"' }] },
      ],
      PostToolUse: [
        { matcher: 'Edit|Write|MultiEdit', hooks: [{ type: 'command', command: 'node "$OTHER_KIT_HOME/hooks/post-edit-token-lint.mjs"' }] },
      ],
      Stop: [
        {
          hooks: [
            { type: 'command', command: 'node "$OTHER_KIT_HOME/hooks/stop-vc-check.mjs"' },
            { type: 'command', timeout: 10, command: 'node "/opt/shared-config/hooks/plain-first-check.js"' },
            { type: 'command', command: 'node "/opt/other/hooks/ah-alien.mjs"' },
            { type: 'command', command: stale },
          ],
        },
      ],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "/opt/shared-config/hooks/route-guide.js"' }] }],
    },
    statusLine: { type: 'command', command: 'bash /opt/shared-config/statusline/statusline.sh' },
    unknownKey: { nested: [1, 2, 3] },
  };
}

/** Чужие записи: всё, кроме команд agent-harness/hooks/ah-*.mjs; опустевшие группы убраны. */
function foreignPart(settings) {
  const copy = JSON.parse(JSON.stringify(settings));
  for (const [event, groups] of Object.entries(copy.hooks ?? {})) {
    copy.hooks[event] = groups
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !OUR_CMD.test(String(h.command ?? ''))) }))
      .filter((g) => g.hooks.length > 0);
    if (copy.hooks[event].length === 0) delete copy.hooks[event];
  }
  return copy;
}

function ourCommands(settings) {
  return Object.entries(settings.hooks ?? {}).flatMap(([event, groups]) =>
    groups.flatMap((g) => (g.hooks ?? []).filter((h) => OUR_CMD.test(String(h.command ?? ''))).map((h) => ({ event, ...h }))));
}

function sourceList(dir, re) {
  const full = path.join(ROOT, dir);
  return fs.existsSync(full) ? fs.readdirSync(full).filter((n) => re.test(n)) : [];
}

/** Поддельный HOME с ~/.claude, где уже живут чужие скиллы, агенты, стили, хуки. */
function fakeHome(t) {
  const home = tmpDir(t, 'ah-home-');
  const claude = path.join(home, '.claude');
  writeFiles(claude, {
    'skills/vc-flow/SKILL.md': '---\nname: vc-flow\n---\nЧужой скилл кита.\n',
    'skills/dp-flow/SKILL.md': '---\nname: dp-flow\n---\nЧужой скилл конвейера.\n',
    'skills/build/SKILL.md': '---\nname: build\n---\nОбщий скилл.\n',
    'skills/build/references/stages.md': '# Этапы\n',
    'skills/ahx-tool/SKILL.md': '---\nname: ahx-tool\n---\nПохож на префикс, но не ah-.\n',
    'agents/reviewer.md': '---\nname: reviewer\n---\n',
    'agents/vc-verifier.md': '---\nname: vc-verifier\n---\n',
    'output-styles/plain-first.md': '# plain-first\n',
    'output-styles/prostymi-slovami.md': '# чужой стиль с похожим именем\n',
    'hooks/plain-first-check.js': '// чужой хук\n',
    'other-kit/hooks/pre-tool-use-guard.mjs': '// чужой кит\n',
    'other-kit.json': '{"home":"/opt/other-kit","version":"0.17.1"}\n',
    'CLAUDE.md': '# Общие правила\n',
    'settings.json': `${JSON.stringify(foreignSettings(home), null, 2)}\n`,
  });
  return { home, claude };
}

function install(home, claude, args = []) {
  return run('scripts/install.mjs', ['--claude-home', claude, '--no-doctor', '--yes', ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
}

const foreignFiles = (claude) => hashTree(claude, (rel) => !OUR.test(rel));
const settingsOf = (claude) => JSON.parse(readText(path.join(claude, 'settings.json')));
const backups = (claude) => fs.readdirSync(claude).filter((n) => BACKUP.test(n));

test('в репо есть что ставить: skills/ah-*, agents/ah-*.md, hooks/ah-*.mjs, settings.template.json', () => {
  assert.ok(sourceList('skills', /^ah-/).length > 0, 'нет skills/ah-*');
  assert.ok(sourceList('agents', /^ah-.*\.md$/).length > 0, 'нет agents/ah-*.md');
  assert.ok(sourceList('hooks', /^ah-.*\.mjs$/).length >= 5, 'нет хуков hooks/ah-*.mjs');
  assert.ok(fs.existsSync(path.join(ROOT, 'hooks', 'settings.template.json')));
  assert.ok(fs.existsSync(path.join(ROOT, 'output-styles', 'ah-prostymi-slovami.md')));
});

test('чистая установка: свои ah-* на месте, чужое побайтно то же, резервная копия создана', (t) => {
  const { home, claude } = fakeHome(t);
  const beforeFiles = foreignFiles(claude);
  const beforeSettingsBytes = fs.readFileSync(path.join(claude, 'settings.json'));
  const original = settingsOf(claude);

  const r = install(home, claude);
  assert.equal(r.code, 0, r.out);

  assert.deepEqual(foreignFiles(claude), beforeFiles, 'чужие файлы изменились');

  for (const skill of sourceList('skills', /^ah-/)) {
    const src = hashTree(path.join(ROOT, 'skills', skill));
    const dst = hashTree(path.join(claude, 'skills', skill));
    assert.deepEqual(dst, src, `скилл ${skill} скопирован не побайтно`);
  }
  for (const agent of sourceList('agents', /^ah-.*\.md$/)) {
    assert.equal(sha256(path.join(claude, 'agents', agent)), sha256(path.join(ROOT, 'agents', agent)), agent);
  }
  assert.ok(fs.existsSync(path.join(claude, 'output-styles', 'ah-prostymi-slovami.md')));
  assert.ok(fs.existsSync(path.join(claude, 'agent-harness', 'hooks', 'ah-guard.mjs')));

  const pointer = JSON.parse(readText(path.join(claude, 'agent-harness.json')));
  assert.equal(pointer.version, readText(path.join(ROOT, 'KIT_VERSION')).trim());
  assert.equal(fs.realpathSync(pointer.home), fs.realpathSync(ROOT));

  const list = backups(claude);
  assert.equal(list.length, 1, `резервных копий: ${list}`);
  assert.ok(fs.readFileSync(path.join(claude, list[0])).equals(beforeSettingsBytes), 'копия не побайтная');

  const after = settingsOf(claude);
  assert.deepEqual(foreignPart(after), foreignPart(original), 'чужие записи settings.json изменились');
  const ours = ourCommands(after);
  const has = (event, name) => ours.some((h) => h.event === event && h.command.includes(`/agent-harness/hooks/${name}.mjs`));
  assert.ok(has('PreToolUse', 'ah-guard'));
  assert.ok(has('PostToolUse', 'ah-post-edit-ui-lint'));
  for (const name of ['ah-stop-check', 'ah-stop-prostymi-slovami', 'ah-stop-ritorika']) assert.ok(has('Stop', name), name);
  assert.ok(!JSON.stringify(after).includes('ah-old-hook'), 'устаревшая запись харнесса должна уйти');
  assert.ok(JSON.stringify(after).includes('/opt/other/hooks/ah-alien.mjs'), 'чужой ah-*.mjs вне agent-harness/hooks остаётся');
  assert.ok(ours.every((h) => !h.command.includes('\\')), 'пути в командах — с /');
  assert.equal(after.outputStyle, 'plain-first', 'outputStyle в ~/.claude не пишется');
});

test('повторный запуск: «без изменений», ничего не меняется, новой копии нет', (t) => {
  const { home, claude } = fakeHome(t);
  assert.equal(install(home, claude).code, 0);
  const snapshot = hashTree(claude);
  const r = install(home, claude);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /без изменений/);
  assert.deepEqual(hashTree(claude), snapshot);
  assert.equal(backups(claude).length, 1);
});

test('устаревший файл внутри skills/ah-* удаляется, чужие каталоги не трогаются', (t) => {
  const { home, claude } = fakeHome(t);
  const skill = sourceList('skills', /^ah-/)[0];
  assert.ok(skill, 'нет ни одного skills/ah-*');
  writeFiles(claude, { [`skills/${skill}/old-file.md`]: 'осталось от старой версии\n' });
  assert.equal(install(home, claude).code, 0);
  assert.ok(!fs.existsSync(path.join(claude, 'skills', skill, 'old-file.md')));
  assert.ok(fs.existsSync(path.join(claude, 'skills', 'ahx-tool', 'SKILL.md')));
});

test('--uninstall снимает только своё и возвращает чужое состояние', (t) => {
  const { home, claude } = fakeHome(t);
  const beforeFiles = foreignFiles(claude);
  const original = settingsOf(claude);
  assert.equal(install(home, claude).code, 0);

  const r = install(home, claude, ['--uninstall']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(foreignFiles(claude), beforeFiles);
  assert.equal(fs.readdirSync(path.join(claude, 'skills')).filter((n) => n.startsWith('ah-')).length, 0);
  assert.equal(fs.readdirSync(path.join(claude, 'agents')).filter((n) => n.startsWith('ah-')).length, 0);
  assert.ok(!fs.existsSync(path.join(claude, 'agent-harness')));
  assert.ok(!fs.existsSync(path.join(claude, 'agent-harness.json')));
  assert.ok(!fs.existsSync(path.join(claude, 'output-styles', 'ah-prostymi-slovami.md')));
  assert.deepEqual(settingsOf(claude), foreignPart(original));

  const again = install(home, claude, ['--uninstall']);
  assert.equal(again.code, 0);
  assert.match(again.out, /без изменений/);
});

test('битый settings.json — остановка без записи', (t) => {
  const { home, claude } = fakeHome(t);
  fs.writeFileSync(path.join(claude, 'settings.json'), '{ это не json');
  const before = fs.readFileSync(path.join(claude, 'settings.json'));
  const r = install(home, claude);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /settings\.json/, 'сообщение должно назвать битый settings.json');
  assert.doesNotMatch(r.out, /Cannot find module/);
  assert.ok(fs.readFileSync(path.join(claude, 'settings.json')).equals(before));
  assert.equal(backups(claude).length, 0);
});

test('--dry-run ничего не пишет', (t) => {
  const { home, claude } = fakeHome(t);
  const snapshot = hashTree(claude);
  const r = install(home, claude, ['--dry-run']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(hashTree(claude), snapshot);
});

test('нет settings.json — создаётся с хуками харнесса', (t) => {
  const { home, claude } = fakeHome(t);
  fs.rmSync(path.join(claude, 'settings.json'));
  assert.equal(install(home, claude).code, 0);
  assert.ok(ourCommands(settingsOf(claude)).length >= 5);
});

test('install.ps1 — только ASCII (критерий 8)', () => {
  const file = path.join(ROOT, 'install.ps1');
  assert.ok(fs.existsSync(file), 'нет install.ps1');
  const bytes = fs.readFileSync(file);
  assert.ok(bytes.every((b) => b < 0x80), 'в install.ps1 есть байты ≥ 0x80');
});

#!/usr/bin/env node
// Установка харнесса на машину: скиллы, агенты, стиль, хуки в ~/.claude и слияние хуков в settings.json.
// Чужое не трогается; повторный запуск — «без изменений». docs/arch/installer.md §2–§4.
//   node scripts/install.mjs [--claude-home <путь>] [--dry-run] [--uninstall] [--no-doctor] [--install] [--yes]
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { opt } from './lib/cli.mjs';
import { HARNESS_ROOT, kitVersion } from './lib/project.mjs';
import { doctorSummary } from './doctor.mjs';

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry-run');
const UNINSTALL = argv.includes('--uninstall');
const NO_DOCTOR = argv.includes('--no-doctor');
const CLAUDE = resolve(opt(argv, '--claude-home') ?? join(homedir(), '.claude'));
const HOME_DIR = realpathSync(HARNESS_ROOT);
const VERSION = kitVersion(HOME_DIR) ?? '0.0.0';
const HOOKS_DIR = join(CLAUDE, 'agent-harness', 'hooks');
const STYLE = 'ah-prostymi-slovami.md';
const OUR_CMD = /agent-harness\/hooks\/ah-[^/"]+\.mjs"?\s*$/;

const major = Number(process.versions.node.split('.')[0]);
if (major < 20) {
  console.error(`Нужен Node 20 или новее, сейчас ${process.versions.node}. Windows: winget install --id OpenJS.NodeJS.LTS -e`);
  process.exit(1);
}

const summary = [];
const line = (mark, text) => summary.push(`[${mark}]   ${text}`);
const fwd = (p) => p.split(sep).join('/');
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');

function files(dir) {
  const out = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const f = join(d, n);
      if (statSync(f).isDirectory()) walk(f);
      else out.push(f);
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

function write(file, data) {
  if (DRY) return;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.ah-tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

function remove(p) {
  if (!DRY) rmSync(p, { recursive: true, force: true });
}

function removeEmptyDirs(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return;
  for (const n of readdirSync(dir)) removeEmptyDirs(join(dir, n));
  if (!readdirSync(dir).length && !DRY) rmSync(dir, { recursive: true, force: true });
}

/** Зеркало src → dst (только внутри dst, принадлежащего харнессу). {copied, removed}. */
function mirror(src, dst) {
  let copied = 0;
  let removed = 0;
  const want = new Set();
  for (const f of files(src)) {
    const r = relative(src, f);
    want.add(r);
    const target = join(dst, r);
    if (existsSync(target) && sha(target) === sha(f)) continue;
    copied += 1;
    if (!DRY) {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(f, target);
    }
  }
  for (const f of files(dst)) {
    if (!want.has(relative(dst, f))) {
      removed += 1;
      remove(f);
    }
  }
  removeEmptyDirs(dst);
  return { copied, removed };
}

const changes = (c) => (c.copied || c.removed ? `обновлено ${c.copied}${c.removed ? `, удалено ${c.removed}` : ''}` : 'без изменений');

// ---- settings.json ----------------------------------------------------------

const settingsFile = join(CLAUDE, 'settings.json');
let settingsText = null;
let settings = {};
if (existsSync(settingsFile)) {
  settingsText = readFileSync(settingsFile, 'utf8');
  try {
    settings = JSON.parse(settingsText.replace(/^﻿/, '') || '{}');
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('ожидался объект');
  } catch (e) {
    console.error(`settings.json не читается как JSON (${settingsFile}): ${e.message}`);
    console.error('Ничего не меняю. Почини файл (или убери его) и запусти установку заново.');
    process.exit(1);
  }
}

function withoutOurs(s) {
  const copy = JSON.parse(JSON.stringify(s));
  if (!copy.hooks || typeof copy.hooks !== 'object') return copy;
  let removed = false;
  for (const [event, groups] of Object.entries(copy.hooks)) {
    if (!Array.isArray(groups)) continue;
    const before = JSON.stringify(groups);
    copy.hooks[event] = groups
      .map((g) => (Array.isArray(g?.hooks) ? { ...g, hooks: g.hooks.filter((h) => !OUR_CMD.test(fwd(String(h?.command ?? '')))) } : g))
      .filter((g) => !Array.isArray(g?.hooks) || g.hooks.length > 0);
    if (JSON.stringify(copy.hooks[event]) !== before) removed = true;
    if (!copy.hooks[event].length) delete copy.hooks[event];
  }
  if (removed && !Object.keys(copy.hooks).length) delete copy.hooks;
  return copy;
}

function withOurs(s) {
  const tpl = JSON.parse(readFileSync(join(HOME_DIR, 'hooks', 'settings.template.json'), 'utf8')).hooks;
  const hooksPath = fwd(HOOKS_DIR);
  const ours = JSON.parse(JSON.stringify(tpl).split('$AGENT_HARNESS_HOME/hooks').join(hooksPath));
  const out = JSON.parse(JSON.stringify(s));
  out.hooks ??= {};
  for (const [event, groups] of Object.entries(ours)) {
    out.hooks[event] = [...(Array.isArray(out.hooks[event]) ? out.hooks[event] : []), ...groups];
  }
  return out;
}

function saveSettings(next) {
  if (JSON.stringify(next) === JSON.stringify(settings)) return 'без изменений';
  if (!DRY) {
    if (settingsText !== null) {
      const d = new Date();
      const p = (n) => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
      copyFileSync(settingsFile, `${settingsFile}.ah-backup-${stamp}`);
    }
    write(settingsFile, `${JSON.stringify(next, null, 2)}\n`);
    const check = JSON.parse(readFileSync(settingsFile, 'utf8'));
    if (JSON.stringify(withoutOurs(check)) !== JSON.stringify(withoutOurs(settings))) {
      console.error('После записи settings.json чужие записи не совпали с исходными — проверь файл и резервную копию рядом.');
      process.exit(1);
    }
  }
  return settingsText === null ? 'создан' : 'обновлено';
}

// ---- снятие ---------------------------------------------------------------------

function uninstall() {
  let n = 0;
  for (const sub of ['skills']) {
    const d = join(CLAUDE, sub);
    if (!existsSync(d)) continue;
    for (const name of readdirSync(d).filter((x) => x.startsWith('ah-'))) {
      remove(join(d, name));
      n += 1;
    }
  }
  const agents = join(CLAUDE, 'agents');
  if (existsSync(agents)) {
    for (const name of readdirSync(agents).filter((x) => /^ah-.*\.md$/.test(x))) {
      remove(join(agents, name));
      n += 1;
    }
  }
  for (const p of [join(CLAUDE, 'output-styles', STYLE), join(CLAUDE, 'agent-harness'), join(CLAUDE, 'agent-harness.json')]) {
    if (existsSync(p)) {
      remove(p);
      n += 1;
    }
  }
  line('ok', `файлы харнесса: ${n ? `убрано ${n}` : 'без изменений'}`);
  line('ok', `settings.json: ${saveSettings(withoutOurs(settings))}`);
  line('--', 'проекты не тронуты: .harness/, .claude/settings.json и project.yaml в них остаются (убрать вручную, если нужно)');
}

// ---- установка ---------------------------------------------------------------

function install() {
  if (!existsSync(CLAUDE)) {
    line('!!', `${CLAUDE} не было — создаю; похоже, Claude Code ещё не запускался`);
    if (!DRY) mkdirSync(CLAUDE, { recursive: true });
  }

  const skillsSrc = join(HOME_DIR, 'skills');
  const skillNames = existsSync(skillsSrc) ? readdirSync(skillsSrc).filter((n) => n.startsWith('ah-') && statSync(join(skillsSrc, n)).isDirectory()) : [];
  const sk = { copied: 0, removed: 0 };
  for (const name of skillNames) {
    const c = mirror(join(skillsSrc, name), join(CLAUDE, 'skills', name));
    sk.copied += c.copied;
    sk.removed += c.removed;
  }
  const skillsDst = join(CLAUDE, 'skills');
  if (existsSync(skillsDst)) {
    for (const name of readdirSync(skillsDst).filter((n) => n.startsWith('ah-') && !skillNames.includes(n))) {
      remove(join(skillsDst, name));
      sk.removed += 1;
    }
  }
  line(skillNames.length ? 'ok' : '!!', `скиллы: ${skillNames.length} (${changes(sk)})`);

  const agentsSrc = join(HOME_DIR, 'agents');
  const agentNames = existsSync(agentsSrc) ? readdirSync(agentsSrc).filter((n) => /^ah-.*\.md$/.test(n)) : [];
  const ag = { copied: 0, removed: 0 };
  for (const name of agentNames) {
    const target = join(CLAUDE, 'agents', name);
    if (existsSync(target) && sha(target) === sha(join(agentsSrc, name))) continue;
    ag.copied += 1;
    if (!DRY) {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(agentsSrc, name), target);
    }
  }
  const agentsDst = join(CLAUDE, 'agents');
  if (existsSync(agentsDst)) {
    for (const name of readdirSync(agentsDst).filter((n) => /^ah-.*\.md$/.test(n) && !agentNames.includes(n))) {
      remove(join(agentsDst, name));
      ag.removed += 1;
    }
  }
  line(agentNames.length ? 'ok' : '!!', `агенты: ${agentNames.length} (${changes(ag)})`);

  const styleSrc = join(HOME_DIR, 'output-styles', STYLE);
  if (existsSync(styleSrc)) {
    const target = join(CLAUDE, 'output-styles', STYLE);
    const same = existsSync(target) && sha(target) === sha(styleSrc);
    if (!same && !DRY) {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(styleSrc, target);
    }
    line('ok', `стиль: ah-prostymi-slovami (${same ? 'без изменений' : 'обновлено'})`);
  } else line('!!', 'стиль: нет output-styles/ah-prostymi-slovami.md в харнессе');

  const hooksSrcDir = join(HOME_DIR, 'hooks');
  const stage = new Map(readdirSync(hooksSrcDir).filter((n) => /\.mjs$/.test(n) || n === 'pre-commit-gitleaks').map((n) => [n, join(hooksSrcDir, n)]));
  let hc = 0;
  for (const [n, src] of stage) {
    const target = join(HOOKS_DIR, n);
    if (existsSync(target) && sha(target) === sha(src)) continue;
    hc += 1;
    if (!DRY) {
      mkdirSync(HOOKS_DIR, { recursive: true });
      copyFileSync(src, target);
    }
  }
  let hr = 0;
  for (const f of files(HOOKS_DIR)) {
    if (!stage.has(relative(HOOKS_DIR, f))) {
      hr += 1;
      remove(f);
    }
  }
  const hookCount = [...stage.keys()].filter((n) => /^ah-.*\.mjs$/.test(n)).length;
  line('ok', `хуки: ${hookCount} в ~/.claude/agent-harness/hooks (${changes({ copied: hc, removed: hr })})`);

  line('ok', `settings.json: ${saveSettings(withOurs(withoutOurs(settings)))}`);

  const pointerFile = join(CLAUDE, 'agent-harness.json');
  const pointer = `${JSON.stringify({ home: HOME_DIR, version: VERSION }, null, 2)}\n`;
  const pointerSame = existsSync(pointerFile) && readFileSync(pointerFile, 'utf8') === pointer;
  if (!pointerSame) write(pointerFile, pointer);
  line('ok', `указатель: ~/.claude/agent-harness.json (${VERSION}, ${pointerSame ? 'без изменений' : 'обновлено'})`);

  if (NO_DOCTOR) line('--', 'doctor: пропущен (--no-doctor)');
  else {
    const args = [join(HOME_DIR, 'scripts', 'doctor.mjs'), '--json'];
    const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
    let res = null;
    try {
      res = JSON.parse(r.stdout);
    } catch { /* вывод не JSON */ }
    for (const [mark, text] of doctorSummary(res)) line(mark, text);
    if (!res?.ok && argv.includes('--install')) {
      spawnSync(process.execPath, [join(HOME_DIR, 'scripts', 'setup', 'fresh-env.mjs'), ...(res?.missing ?? []).map((m) => m.id)], { stdio: 'inherit' });
    }
  }
}

console.log(`Харнесс ${VERSION}: ${UNINSTALL ? 'снятие' : 'установка'}${DRY ? ' (пробный прогон, ничего не пишу)' : ''}`);
console.log(`  харнесс: ${HOME_DIR}`);
console.log(`  claude:  ${CLAUDE}`);
if (UNINSTALL) uninstall();
else install();
for (const l of summary) console.log(l);
const bad = summary.some((l) => l.startsWith('[!!]'));
if (!bad && !UNINSTALL) console.log('\nГотово. Новые скиллы видны в новой сессии Claude Code.');
process.exit(bad ? 1 : 0);

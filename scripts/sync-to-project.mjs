#!/usr/bin/env node
// Синхронизация харнесса в проект: копия .harness/, CLAUDE.md проекта (блок между маркерами), настройки Claude Code
// проекта, .gitignore, .gitattributes, рендер .github/workflows/ah-check.yml, git-хук pre-commit, заготовка ловушки QA,
// зависимости .harness/scripts (npm ci, если их нет или сменился package-lock.json). Идемпотентна. docs/arch/installer.md §5.
//   node <харнесс>/scripts/sync-to-project.mjs [путь проекта] [--deps — поставить зависимости принудительно] [--dry-run]
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { artifactPath } from './lib/artifacts.mjs';
import { positionals } from './lib/cli.mjs';
import { ensureDeps } from './lib/deps.mjs';
import { HARNESS_ROOT, findProjectRoot, isProjectDir, kitVersion, loadManifest } from './lib/project.mjs';

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry-run');
const target = resolve(positionals(argv)[0] ?? findProjectRoot() ?? process.cwd());

if (!isProjectDir(target)) {
  console.error(`В ${target} нет project.yaml со строкой «harness: agent-harness» — это не папка проекта.`);
  process.exit(1);
}
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const DEPS_HASH = '.deps-hash';

/** npm ci в <копия>/scripts — если зависимостей нет или сменился package-lock.json (хеш в .harness/.deps-hash); --deps — принудительно. */
function installDeps(copy) {
  const lock = join(copy, 'scripts', 'package-lock.json');
  const hashFile = join(copy, DEPS_HASH);
  const lockHash = existsSync(lock) ? sha(lock) : null;
  const hadHash = existsSync(hashFile) ? readFileSync(hashFile, 'utf8').trim() : null;
  const why = argv.includes('--deps') ? 'по --deps'
    : !existsSync(join(copy, 'scripts', 'node_modules')) ? 'их не было'
      : lockHash && hadHash !== lockHash ? 'сменился package-lock.json' : null;
  if (!why) return 'зависимости .harness/scripts: без изменений';
  if (DRY) return `зависимости .harness/scripts: поставились бы (${why})`;
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: join(copy, 'scripts'), stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    process.exitCode = 1;
    return 'зависимости .harness/scripts: npm ci не прошёл — смотри вывод; повтор: node .harness/scripts/sync-to-project.mjs --deps';
  }
  if (lockHash) writeFileSync(hashFile, `${lockHash}\n`);
  return `зависимости .harness/scripts: поставлены (${why})`;
}

if (resolve(target) === resolve(HARNESS_ROOT, '..') && existsSync(join(target, '.harness', 'scripts', 'sync-to-project.mjs')) && resolve(HARNESS_ROOT) === resolve(target, '.harness')) {
  // из копии в проекте — только зависимости: остальное синхронизирует установленный харнесс
  if (!argv.includes('--deps')) {
    console.error('Запусти sync-to-project из установленного харнесса, а не из копии .harness/ проекта (из копии — только --deps).');
    process.exit(1);
  }
  console.log(`sync-to-project --deps → ${target}\n  ${installDeps(HARNESS_ROOT)}`);
  process.exit(process.exitCode ?? 0);
}

await ensureDeps(['yaml']);
const YAML = await import('yaml');
const manifest = await loadManifest(target);
const { adaptersFor } = await import('./stacks/index.mjs');
const adapters = await adaptersFor(manifest);

const PARTS = ['scripts', 'schema', 'process', 'rules', 'guides', 'design', 'mvp', 'templates/docs', 'templates/design'];
const SINGLE = ['hooks/pre-commit-gitleaks', 'KIT_VERSION'];
const SKIP = new Set(['node_modules', '.git']);
/** Служебные файлы копии, которых нет в харнессе: зеркалирование их не удаляет. */
const KEEP = new Set([DEPS_HASH]);
const report = [];

function list(dir) {
  const out = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      if (SKIP.has(n)) continue;
      const f = join(d, n);
      if (statSync(f).isDirectory()) walk(f);
      else out.push(f);
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

function put(file, data) {
  if (DRY) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}

// ---- .harness/ -----------------------------------------------------------------

const dest = join(target, '.harness');
const want = new Map();
for (const part of PARTS) for (const f of list(join(HARNESS_ROOT, part))) want.set(relative(HARNESS_ROOT, f), f);
for (const s of SINGLE) if (existsSync(join(HARNESS_ROOT, s))) want.set(join(...s.split('/')), join(HARNESS_ROOT, s));

let copied = 0;
let removed = 0;
for (const [r, src] of want) {
  const to = join(dest, r);
  if (existsSync(to) && sha(to) === sha(src)) continue;
  copied += 1;
  if (!DRY) {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(src, to);
  }
}
for (const f of list(dest)) {
  if (!want.has(relative(dest, f)) && !KEEP.has(relative(dest, f))) {
    removed += 1;
    if (!DRY) rmSync(f, { force: true });
  }
}
report.push(`.harness/: ${copied || removed ? `обновлено ${copied}, удалено ${removed}` : 'без изменений'} (версия ${kitVersion()})`);

// ---- CLAUDE.md проекта -----------------------------------------------------------
// Claude Code читает CLAUDE.md только из папки проекта: без этого шага шесть правил не действуют.
// Блок между маркерами собирается заново при каждом sync (8.4); чужой текст вне маркеров не трогается.

const BEGIN = '<!-- agent-harness: начало блока — собирает sync-to-project.mjs, руками не править -->';
const END = '<!-- agent-harness: конец блока -->';

/** Относительные ссылки markdown из файла харнесса base/… → пути от корня проекта через .harness/. */
const relink = (text, base) => text.replace(/\]\((?!https?:|#|\/|mailto:)([^)\s]+)\)/g, (_, target) => `](${posix.normalize(posix.join('.harness', base, target))})`);

function sixRules() {
  const text = readFileSync(join(HARNESS_ROOT, 'CLAUDE.md'), 'utf8');
  const start = text.indexOf('## Шесть правил');
  if (start === -1) return null;
  const end = text.indexOf('\n---', start);
  return relink(text.slice(start, end === -1 ? undefined : end).trimEnd(), '');
}

function mvpRules() {
  const f = join(HARNESS_ROOT, 'mvp', 'CLAUDE.md');
  if (!existsSync(f)) return null;
  return relink(readFileSync(f, 'utf8').replace(/^# .*\n+/, '').trimEnd(), 'mvp').replace(/^## /gm, '### ');
}

{
  const rules = sixRules();
  const mvp = manifest.kit === 'mvp' ? mvpRules() : null;
  if (!rules) {
    report.push('CLAUDE.md: в CLAUDE.md харнесса нет раздела «Шесть правил» — блок не собран');
    process.exitCode = 1;
  } else {
    if (manifest.kit === 'mvp' && !mvp) {
      report.push('CLAUDE.md: в манифесте kit: mvp, а в харнессе нет mvp/CLAUDE.md — правила MVP не попали');
      process.exitCode = 1;
    }
    const block = [
      BEGIN,
      '',
      '# Правила работы над этим проектом',
      '',
      `Проект ведётся по харнессу для вайбкодера, версия ${kitVersion()}. Копия харнесса — \`.harness/\`;`,
      'пути вида `process/05-task.md` в его документах считаются от `.harness/`.',
      '',
      '**Карта.** Точка входа — `/ah-flow`. Порядок шагов — [.harness/process/00-flow.md](.harness/process/00-flow.md),',
      'доска — `00-status.md` (пишет только `status-mark.mjs`).',
      '',
      rules,
      '',
      ...(mvp
        ? ['---', '', '## Маршрут MVP — в манифесте `kit: mvp`', '',
          'Порядок шагов — [.harness/mvp/process/00-flow.md](.harness/mvp/process/00-flow.md), не полная таблица.', '', mvp, '']
        : []),
      'Блок собирается заново при каждом `sync-to-project` (шаг 8.4): правки внутри маркеров пропадут.',
      'Свой текст пиши выше или ниже маркеров.',
      '',
      END,
    ].join('\n');
    const file = join(target, 'CLAUDE.md');
    const was = existsSync(file) ? readFileSync(file, 'utf8') : null;
    let next;
    if (was === null) next = `${block}\n`;
    else {
      const i = was.indexOf(BEGIN);
      if (i === -1) next = `${was.trimEnd()}\n\n${block}\n`;
      else {
        const j = was.indexOf(END, i);
        const tail = j === -1 ? '' : was.slice(j + END.length).replace(/^\r?\n/, '');
        next = `${was.slice(0, i)}${block}\n${tail}`;
      }
    }
    if (next === was) report.push('CLAUDE.md: без изменений');
    else {
      put(file, next);
      report.push(was === null ? 'CLAUDE.md: создан (шесть правил харнесса и карта)' : 'CLAUDE.md: блок харнесса обновлён, текст вне маркеров не тронут');
    }
  }
}

// ---- .claude/settings.json проекта -------------------------------------------

{
  const tpl = JSON.parse(readFileSync(join(HARNESS_ROOT, 'hooks', 'settings.template.json'), 'utf8')).permissions;
  const file = join(target, '.claude', 'settings.json');
  let cfg = {};
  let readable = true;
  if (existsSync(file)) {
    try {
      cfg = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
    } catch {
      readable = false;
      report.push('.claude/settings.json: не читается как JSON — разрешения не прописаны, почини файл');
      process.exitCode = 1;
    }
  }
  if (readable) {
    const before = JSON.stringify(cfg);
    const perm = { ...(cfg.permissions ?? {}) };
    const allow = [...tpl.allow, ...adapters.flatMap((a) => a.permissions)];
    perm.allow = [...new Set([...(perm.allow ?? []), ...allow])];
    perm.deny = [...new Set([...(perm.deny ?? []), ...tpl.deny])];
    perm.defaultMode ??= 'acceptEdits';
    cfg.permissions = perm;
    cfg.outputStyle ??= 'ah-prostymi-slovami';
    if (JSON.stringify(cfg) !== before) {
      put(file, `${JSON.stringify(cfg, null, 2)}\n`);
      report.push('.claude/settings.json: разрешения харнесса и стека дописаны');
    } else report.push('.claude/settings.json: без изменений');
  }
}

// ---- .gitignore, .gitattributes ----------------------------------------------

{
  const file = join(target, '.gitignore');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const need = [...new Set([...adapters.flatMap((a) => a.gitignore), '.env', '.env.*', '!.env.example', 'secrets/', '.harness-pack/', '.harness/scripts/node_modules/', 'bin/', 'qa/runs/'])]
    .filter((l) => !have.has(l));
  if (need.length) {
    const block = have.has('# agent-harness') ? need : ['# agent-harness', ...need];
    put(file, `${text.replace(/\s*$/, text ? '\n\n' : '')}${block.join('\n')}\n`);
    report.push(`.gitignore: дописано ${need.length}`);
  } else report.push('.gitignore: без изменений');
}

{
  const file = join(target, '.gitattributes');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (!text.split(/\r?\n/).some((l) => l.trim() === '* text=auto eol=lf')) {
    put(file, `* text=auto eol=lf\n${text}`);
    report.push('.gitattributes: строка * text=auto eol=lf добавлена');
  } else report.push('.gitattributes: без изменений');
}

// ---- .github/workflows/ah-check.yml -------------------------------------------

{
  const tplFile = join(HARNESS_ROOT, 'templates', 'project', 'ci', 'ah-check.yml.tmpl');
  if (!existsSync(tplFile)) report.push('ah-check.yml: нет шаблона в харнессе — пропущено');
  else {
    const raw = readFileSync(tplFile, 'utf8');
    const head = raw.split(/\r?\n/).filter((l) => l.startsWith('#')).join('\n');
    const wf = YAML.parse(raw);
    const job = wf.jobs.check;
    const setup = adapters.flatMap((a) => a.ci?.setup ?? []);
    const at = job.steps.findIndex((s) => String(s.uses ?? '').startsWith('actions/setup-node'));
    job.steps.splice(at + 1, 0, ...setup);
    // ci.env адаптеров (настройки инструментов стека) — до переменных ядра: APP_ENV и базу адаптер не переопределяет
    const stackEnv = Object.assign({}, ...adapters.map((a) => a.ci?.env ?? {}));
    if (manifest.storage?.type === 'postgres') {
      const services = Object.assign({}, ...adapters.map((a) => a.ci?.services ?? {}));
      if (Object.keys(services).length) job.services = services;
      // одна строка libpq для всех стеков; TEST_DATABASE_URL — для шага testdb и тестов с базой (без неё они пропускаются)
      const url = 'postgres://postgres:${{ secrets.CI_PG }}@localhost:5432/postgres?sslmode=disable';
      job.env = { ...job.env, ...stackEnv, APP_ENV: 'test', DATABASE_URL: url, TEST_DATABASE_URL: url };
    } else {
      job.env = { ...job.env, ...stackEnv, APP_ENV: 'test', NO_DATABASE: '1' };
    }
    const out = `${head}\n${YAML.stringify(wf, { lineWidth: 0 })}`;
    const file = join(target, '.github', 'workflows', 'ah-check.yml');
    if (existsSync(file) && readFileSync(file, 'utf8') === out) report.push('ah-check.yml: без изменений');
    else {
      put(file, out);
      report.push('.github/workflows/ah-check.yml: собран из адаптеров');
    }
  }
}

// ---- .git/hooks/pre-commit ---------------------------------------------------
// Агенту запись в .git/hooks запрещена (ah-guard), поэтому хук ставит этот скрипт.

{
  const HOOK_MARK = '# Git-хук pre-commit: не даёт закоммитить секрет.';
  const src = readFileSync(join(HARNESS_ROOT, 'hooks', 'pre-commit-gitleaks'), 'utf8');
  const r = spawnSync('git', ['rev-parse', '--git-path', 'hooks/pre-commit'], { cwd: target, encoding: 'utf8' });
  const rel = r.status === 0 ? r.stdout.trim() : '';
  if (!rel) report.push('pre-commit: не git-репозиторий — хук поставится при следующем запуске после git init');
  else {
    const file = resolve(target, rel);
    const cur = existsSync(file) ? readFileSync(file, 'utf8') : null;
    if (relative(target, file).startsWith('..') || isAbsolute(relative(target, file))) {
      report.push(`pre-commit: каталог хуков git вне проекта (${file}) — не трогаю; поиск секретов при коммите не стоит`);
      process.exitCode = 1;
    } else if (cur === src) report.push('pre-commit: без изменений');
    else if (cur !== null && !cur.includes(HOOK_MARK)) {
      report.push('pre-commit: в проекте чужой хук — не трогаю; поиск секретов при коммите не стоит');
      process.exitCode = 1;
    } else {
      if (!DRY) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, src);
        chmodSync(file, 0o755);
      }
      report.push('pre-commit: поставлен поиск секретов (hooks/pre-commit-gitleaks)');
    }
  }
}

// ---- заготовка ловушки QA ------------------------------------------------------
// Ловушку правит только человек (ah-guard блокирует запись агента); заготовку кладёт скрипт, если её нет.

if ((manifest.frontend?.kind ?? 'none') !== 'none') {
  const rel = artifactPath('qa_trap') ?? 'qa/_lovushka.json';
  const file = join(target, ...rel.split('/'));
  if (existsSync(file)) report.push(`${rel}: на месте`);
  else {
    put(file, readFileSync(join(HARNESS_ROOT, 'templates', 'project', 'qa', '_lovushka.json')));
    report.push(`${rel}: заготовка положена — человек заменяет в ней одно слово (process/06-qa-pervyy-raz.md §3)`);
  }
}

// ---- зависимости копии -------------------------------------------------------

report.push(installDeps(join(target, '.harness')));

console.log(`sync-to-project → ${target}${DRY ? ' (пробный прогон)' : ''}`);
for (const l of report) console.log(`  ${l}`);

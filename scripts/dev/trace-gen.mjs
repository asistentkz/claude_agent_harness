#!/usr/bin/env node
// Дописывает в trace.json записи для файлов репо, у которых их нет, и пересобирает TRACE.md.
// Существующие записи не трогает; записи удалённых файлов убирает (переезды — RENAMES).
// Источник по TRACE-логике: K — кит, D — конвейер дизайна, C — общий конфиг, S — Superpowers, иначе new.
//   node scripts/dev/trace-gen.mjs [--root <каталог>] [--sources <json>] [--dry-run]
// С --sources ({ "K": "<путь>", "D": "<путь>", … }) кандидаты-источники сверяются с git ls-files источника:
// несуществующий отбрасывается; не осталось ни одного — запись new.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMain, opt } from '../lib/cli.mjs';
import { HARNESS_ROOT } from '../lib/project.mjs';
import { renderTraceMd } from '../lib/trace.mjs';
import { repoFiles } from '../lib/repo-files.mjs';
import { git } from '../lib/git.mjs';

export const SOURCES = {
  K: 'кит вайбкодера предыдущего проекта, 0.17.1',
  D: 'конвейер дизайна',
  C: 'общий конфиг Claude Code',
  S: 'Superpowers (MIT, см. NOTICE)',
};

/** Переезды файлов внутри репо: запись едет вместе с файлом. */
export const RENAMES = {
  'templates/project/qa/scenarios/_lovushka.json': 'templates/project/qa/_lovushka.json',
};

const SKILL_FROM = {
  'ah-brief': ['K:skills/vc-brief/', 'D:skills/dp-brief/'],
  'ah-build': ['K:skills/vc-build/'],
  'ah-check': ['K:skills/vc-check/'],
  'ah-code-optimizer': ['K:skills/vc-code-optimizer/'],
  'ah-db-optimizer': ['K:skills/vc-db-optimizer/'],
  'ah-doctor': ['K:skills/vc-doctor/'],
  'ah-flow': ['K:skills/vc-flow/', 'D:skills/dp-flow/'],
  'ah-handoff': ['K:skills/vc-handoff/'],
  'ah-prep': ['K:skills/vc-prep/'],
  'ah-push': ['K:skills/vc-push/'],
  'ah-qa': ['K:skills/vc-qa/'],
  'ah-repo': ['K:skills/vc-repo/'],
  'ah-server': ['K:skills/vc-server/'],
  'ah-start': ['K:skills/vc-start/'],
  'ah-task': ['K:skills/vc-task/'],
  'ah-tz': ['K:skills/vc-tz/'],
  'ah-catalog': ['D:skills/dp-catalog/'],
  'ah-spec': ['D:skills/dp-spec/', 'K:skills/vc-spec/'],
  'ah-draw': ['D:skills/dp-draw/', 'K:skills/vc-draw/'],
  'ah-design-verify': ['D:skills/dp-verify/'],
  'ah-design-handoff': ['D:skills/dp-handoff/'],
  'ah-figma': ['D:skills/dp-figma/', 'K:skills/vc-figma/'],
  'ah-systematic-debugging': ['S:skills/systematic-debugging/'],
  'ah-receiving-code-review': ['S:skills/receiving-code-review/'],
  'ah-verification-before-completion': ['S:skills/verification-before-completion/'],
};

const AGENT_FROM = {
  'ah-design-verifier': ['D:agents/dp-verifier.md'],
  'ah-scout': ['D:agents/dp-scout.md', 'K:agents/docs-scout.md'],
  'ah-verifier': ['K:agents/vc-verifier.md'],
  'ah-reviewer': ['K:agents/vc-reviewer.md'],
  'ah-security': ['K:agents/vc-security.md'],
  'ah-qa-scenarist': ['K:agents/qa-scenarist.md'],
  'ah-qa-judge': ['K:agents/qa-judge.md'],
  'ah-qa-second-judge': ['K:agents/qa-second-judge.md'],
};

const DOC_FROM = {
  '10-biznes-tz.md': ['D:templates/docs/10-biznes-tz.md', 'K:templates/docs/10-biznes-tz.md'],
  '20-dizayn-tz.md': ['D:templates/docs/20-dizayn-tz.md', 'K:templates/docs/21-tz-dizayn.md'],
  '25-revyu-pokrytiya.md': ['D:templates/docs/30-revyu-pokrytiya.md'],
  '90-log-novogo.md': ['D:templates/docs/90-log-novogo.md'],
};

/** Кандидаты-источники файла по TRACE-логике; [] — файл новый. */
export function candidates(file) {
  const seg = file.split('/');
  if (/^(guides\/(backend|profiles)|tests)\//.test(file)) return [];
  if (seg[0] === 'skills' && SKILL_FROM[seg[1]]) return SKILL_FROM[seg[1]].map((p) => p + seg.slice(2).join('/'));
  if (seg[0] === 'agents') return AGENT_FROM[seg[1].replace(/\.md$/, '')] ?? [];
  if (seg[0] === 'design') return [`D:${seg.slice(1).join('/')}`];
  if (file.startsWith('templates/design/')) return [`D:templates/${seg.slice(2).join('/')}`];
  if (file.startsWith('templates/docs/')) return DOC_FROM[seg[2]] ?? [`K:${file}`];
  // каркасы бэкенда: кандидат — тот же путь в каркасе кита (он на Go); с --sources несуществующее отбрасывается → new
  if (/^templates\/backend-(go|python|php)\//.test(file)) return [`K:templates/project/backend/${seg.slice(2).join('/')}`];
  if (file.startsWith('templates/project/')) return [`K:${file}`];
  if (file === 'guides/README.md' || file === 'guides/own-db.md') return [`K:standards/${seg[1]}`];
  if (file === 'output-styles/ah-prostymi-slovami.md') return ['K:output-styles/prostymi-slovami.md'];
  if (/^(process|rules|mvp)\//.test(file)) return [`K:${file}`];
  if (['AGENTS.md', 'CLAUDE.md', 'INSTRUKCIYA.md', 'MODELS.md', 'README.md', 'USTANOVKA.md'].includes(file)) return [`K:${file}`];
  return [];
}

function sourceLists(sourcesFile) {
  if (!sourcesFile) return null;
  const map = JSON.parse(readFileSync(sourcesFile, 'utf8'));
  const lists = {};
  for (const [alias, dir] of Object.entries(map)) {
    const out = git(['ls-files'], dir);
    if (out !== null) lists[alias] = new Set(out.split(/\r?\n/).filter(Boolean));
  }
  return lists;
}

export function entryFor(file, lists = null) {
  const refs = candidates(file).filter((ref) => {
    if (!lists) return true;
    const [alias, ...rest] = ref.split(':');
    return !lists[alias] || lists[alias].has(rest.join(':'));
  });
  if (!refs.length) return { mode: 'new' };
  return { mode: 'adapted', from: refs.length === 1 ? refs[0] : refs };
}

export function traceGen(root, { sourcesFile = null } = {}) {
  const file = join(root, 'trace.json');
  const trace = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { version: '0.1.0', normalize: [], files: {}, dropped: {} };
  trace.sources = { ...SOURCES, ...(trace.sources ?? {}) };
  const old = trace.files ?? {};
  for (const [from, to] of Object.entries(RENAMES)) if (old[from] && !old[to]) old[to] = old[from];
  const lists = sourceLists(sourcesFile);
  const files = {};
  let added = 0;
  for (const f of repoFiles(root)) {
    if (old[f]) files[f] = old[f];
    else {
      files[f] = entryFor(f, lists);
      added += 1;
    }
  }
  const removed = Object.keys(old).filter((f) => !files[f]).length;
  trace.files = files;
  return { trace, added, removed };
}

if (isMain(import.meta.url)) {
  const root = resolve(opt(process.argv, '--root') ?? HARNESS_ROOT);
  const sources = opt(process.argv, '--sources');
  const { trace, added, removed } = traceGen(root, { sourcesFile: sources ? resolve(sources) : null });
  if (!process.argv.includes('--dry-run')) {
    writeFileSync(join(root, 'trace.json'), `${JSON.stringify(trace, null, 2)}\n`);
    writeFileSync(join(root, 'TRACE.md'), renderTraceMd(trace));
  }
  console.log(`trace.json: добавлено ${added}, убрано ${removed}; TRACE.md ${process.argv.includes('--dry-run') ? 'не писался (--dry-run)' : 'пересобран'}`);
}

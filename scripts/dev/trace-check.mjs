#!/usr/bin/env node
// Критерий 11: происхождение файлов. (1) у каждого файла репо ровно одна запись в trace.json и наоборот;
// (2) файл режима as-is равен источнику после normalize; (3) каждый файл источника отображён или в dropped;
// (4) TRACE.md совпадает с генерацией. --public — только (1) и (4): источников в публичном CI нет.
//   node scripts/dev/trace-check.mjs [--public] [--root <каталог>] [--sources <json>] [--write]
// Файл источников (вне git): { "K": "<путь>", "D": "<путь>", "C": "<путь>" }, по умолчанию .trace-sources.json.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMain, opt } from '../lib/cli.mjs';
import { HARNESS_ROOT } from '../lib/project.mjs';
import { renderTraceMd } from '../lib/trace.mjs';
import { repoFiles } from '../lib/repo-files.mjs';
import { git } from '../lib/git.mjs';
import { matchGlob } from '../lib/glob.mjs';

const normalizeText = (text, table = []) => table.reduce((t, { from, to }) => t.split(from).join(to), text.replace(/\r\n/g, '\n'));

export function traceCheck(root, { pub = false, sourcesFile = null } = {}) {
  const problems = [];
  const traceFile = join(root, 'trace.json');
  if (!existsSync(traceFile)) return ['нет trace.json'];
  const trace = JSON.parse(readFileSync(traceFile, 'utf8'));
  const entries = trace.files ?? {};
  const files = repoFiles(root);
  const set = new Set(files);
  for (const f of files) if (!entries[f]) problems.push(`${f}: нет записи в trace.json`);
  for (const f of Object.keys(entries)) if (!set.has(f)) problems.push(`${f}: запись в trace.json, а файла в репо нет`);
  for (const [f, e] of Object.entries(entries)) {
    if (!['new', 'adapted', 'as-is'].includes(e.mode)) problems.push(`${f}: неизвестный режим ${e.mode}`);
    if (e.mode !== 'new' && !e.from) problems.push(`${f}: режим ${e.mode} без источника from`);
  }
  const md = join(root, 'TRACE.md');
  if (!existsSync(md) || readFileSync(md, 'utf8').replace(/\r\n/g, '\n') !== renderTraceMd(trace)) {
    problems.push('TRACE.md устарел: node scripts/dev/trace-check.mjs --write');
  }
  if (pub) return problems;

  const srcFile = sourcesFile ?? join(root, '.trace-sources.json');
  if (!existsSync(srcFile)) return [...problems, `нет файла источников ${srcFile}: запусти с --public или укажи --sources`];
  const sources = JSON.parse(readFileSync(srcFile, 'utf8'));
  const parse = (ref) => {
    const m = /^([A-Z]):(.+)$/.exec(ref);
    return m ? { alias: m[1], path: m[2] } : null;
  };
  const mapped = new Set();
  for (const [f, e] of Object.entries(entries)) {
    for (const ref of [e.from ?? []].flat()) {
      mapped.add(ref);
      const p = parse(ref);
      if (!p || !sources[p.alias]) {
        problems.push(`${f}: источник ${ref} не разрешается`);
        continue;
      }
      const src = join(sources[p.alias], ...p.path.split('/'));
      if (!existsSync(src)) problems.push(`${f}: источника ${ref} нет на диске`);
      else if (e.mode === 'as-is' && normalizeText(readFileSync(src, 'utf8'), trace.normalize) !== readFileSync(join(root, ...f.split('/')), 'utf8').replace(/\r\n/g, '\n')) {
        problems.push(`${f}: режим as-is, а файл отличается от ${ref} после normalize`);
      }
    }
  }
  const dropped = Object.keys(trace.dropped ?? {});
  for (const [alias, dir] of Object.entries(sources)) {
    const list = git(['ls-files'], dir);
    if (list === null) {
      problems.push(`источник ${alias}: не git-репо (${dir})`);
      continue;
    }
    for (const f of list.split(/\r?\n/).filter(Boolean)) {
      const ref = `${alias}:${f}`;
      if (mapped.has(ref) || dropped.some((d) => d === ref || matchGlob(ref, d))) continue;
      problems.push(`${ref}: файл источника не отображён и не в dropped`);
    }
  }
  return problems;
}

if (isMain(import.meta.url)) {
  const root = resolve(opt(process.argv, '--root') ?? HARNESS_ROOT);
  if (process.argv.includes('--write')) {
    const trace = JSON.parse(readFileSync(join(root, 'trace.json'), 'utf8'));
    writeFileSync(join(root, 'TRACE.md'), renderTraceMd(trace));
    console.log('TRACE.md пересобран');
  }
  const sources = opt(process.argv, '--sources');
  const problems = traceCheck(root, { pub: process.argv.includes('--public'), sourcesFile: sources ? resolve(sources) : null });
  for (const p of problems) console.log(`  x ${p}`);
  console.log(problems.length ? `\nКРАСНЫЙ — расхождений: ${problems.length}` : 'ЗЕЛЁНЫЙ — trace.json и TRACE.md сходятся');
  process.exit(problems.length ? 1 : 0);
}

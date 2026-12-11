#!/usr/bin/env node
// Битые ссылки: относительные ссылки и якоря в *.md, ссылки на правила rule:<id> в *.mjs и *.md,
// пути «вид из проекта» .harness/… (разрешаются в корень харнесса), href/src и якоря страниц *.html в корне. Критерий 2.
//   node check-links.mjs [--root <каталог>] [--json]
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isMain, opt } from './lib/cli.mjs';
import { HARNESS_ROOT } from './lib/project.mjs';
import { walk, rel } from './lib/fsx.mjs';

const IGNORED = new Set(['.git', 'node_modules', '.harness', '.harness-pack', 'tests', 'fixtures', 'bin', 'vendor', 'dist', 'build']);

/** Якорь заголовка по правилам GitHub. */
export function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[`*_~]/g, (c) => (c === '_' ? '_' : ''))
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

const anchorCache = new Map();
function anchors(file) {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const seen = new Map();
  const set = new Set();
  let fence = false;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const base = slug(m[1]);
    const n = seen.get(base) ?? 0;
    set.add(n ? `${base}-${n}` : base);
    seen.set(base, n + 1);
  }
  for (const m of readFileSync(file, 'utf8').matchAll(/<a\s+(?:name|id)=["']([^"']+)["']/g)) set.add(m[1]);
  anchorCache.set(file, set);
  return set;
}

function loadRules(root) {
  for (const base of [join(root, 'schema'), join(root, '.harness', 'schema')]) {
    const idx = join(base, 'rules-index.json');
    if (!existsSync(idx)) continue;
    const index = JSON.parse(readFileSync(idx, 'utf8'));
    const src = join(root, ...(index.source ?? 'schema/RULES.md').split('/'));
    const srcFile = existsSync(src) ? src : join(base, 'RULES.md');
    return { ids: new Set(index.rules.map((r) => r.id)), anchors: existsSync(srcFile) ? anchors(srcFile) : new Set(), source: rel(root, srcFile) };
  }
  return null;
}

export function checkLinks(root) {
  const broken = [];
  const rules = loadRules(root);
  const files = walk(root, ['.md', '.mjs'], [], IGNORED);
  const ruleRef = (id, where) => {
    if (!rules) broken.push({ where, target: `rule:${id}`, why: 'нет schema/rules-index.json' });
    else if (!rules.ids.has(id)) broken.push({ where, target: `rule:${id}`, why: 'правила нет в schema/rules-index.json' });
    else if (!rules.anchors.has(id)) broken.push({ where, target: `rule:${id}`, why: `у правила нет раздела в ${rules.source}` });
  };
  for (const file of files) {
    const r = rel(root, file);
    const text = readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/);
    if (file.endsWith('.mjs')) {
      lines.forEach((line, i) => {
        for (const m of line.matchAll(/\brule:\s*['"]([a-z0-9][\w-]*)['"]/g)) ruleRef(m[1], `${r}:${i + 1}`);
      });
      continue;
    }
    let fence = false;
    lines.forEach((line, i) => {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      if (fence) return;
      const plain = line.replace(/`[^`]*`/g, '');
      for (const m of plain.matchAll(/\brule:([a-z0-9][a-z0-9-]*)/g)) ruleRef(m[1], `${r}:${i + 1}`);
      for (const m of plain.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
        const target = m[1];
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        const [p, hash] = target.split('#');
        let dest;
        if (!p) dest = file;
        else if (/^\.harness\//.test(p)) {
          // в проекте — копия .harness/; в репо харнесса — его корень
          const inProject = join(root, ...p.split('/'));
          dest = existsSync(inProject) ? inProject : join(root, ...p.replace(/^\.harness\//, '').split('/'));
        }
        else dest = resolve(dirname(file), decodeURIComponent(p));
        if (!existsSync(dest)) {
          broken.push({ where: `${r}:${i + 1}`, target, why: 'файла нет' });
          continue;
        }
        if (hash && dest.endsWith('.md') && statSync(dest).isFile() && !anchors(dest).has(decodeURIComponent(hash).toLowerCase())) {
          broken.push({ where: `${r}:${i + 1}`, target, why: 'нет такого раздела (якоря)' });
        }
      }
    });
  }
  // страницы в корне (SHEMA.html): относительные href/src и якоря внутри страницы
  const pages = walk(root, ['.html'], [], IGNORED).filter((f) => !rel(root, f).includes('/'));
  for (const file of pages) {
    const r = rel(root, file);
    const text = readFileSync(file, 'utf8');
    const ids = new Set([...text.matchAll(/\sid=["']([^"']+)["']/g)].map((m) => m[1]));
    text.split(/\r?\n/).forEach((line, i) => {
      for (const m of line.matchAll(/\s(?:href|src)=["']([^"']+)["']/g)) {
        const target = m[1];
        if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue;
        const [p, hash] = target.split('#');
        if (!p) {
          if (hash && !ids.has(decodeURIComponent(hash))) broken.push({ where: `${r}:${i + 1}`, target, why: 'нет такого id на странице' });
          continue;
        }
        if (!existsSync(resolve(dirname(file), decodeURIComponent(p)))) broken.push({ where: `${r}:${i + 1}`, target, why: 'файла нет' });
      }
    });
  }
  return { files: files.length + pages.length, broken };
}

if (isMain(import.meta.url)) {
  const root = resolve(opt(process.argv, '--root') ?? HARNESS_ROOT);
  const res = checkLinks(root);
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ ok: res.broken.length === 0, ...res })}\n`);
  } else {
    for (const b of res.broken) console.log(`  x ${b.where}: ${b.target} — ${b.why}`);
    console.log(`\nфайлов: ${res.files}, битых ссылок: ${res.broken.length}`);
    console.log(res.broken.length ? 'КРАСНЫЙ — почини ссылки' : 'ЗЕЛЁНЫЙ');
  }
  process.exit(res.broken.length ? 1 : 0);
}

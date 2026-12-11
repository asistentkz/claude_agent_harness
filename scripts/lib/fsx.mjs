// Файловые помощники: атомарная запись, обход дерева.
import { existsSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Запись через временный файл и переименование, LF. */
export function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

export const IGNORED_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'coverage', '.venv', '__pycache__', 'vendor',
  '.harness', '.harness-pack', 'bin', '.cache',
  '.ruff_cache', '.mypy_cache', '.pytest_cache', '.phpunit.cache', '.tools',
]);

/** Каталоги по паре имён (не по одному имени: storage/app — код, storage/framework — кеш Laravel). */
export const IGNORED_SUBDIRS = ['storage/framework', 'bootstrap/cache'];
const subdirIgnored = (full) => {
  const p = full.split(sep).join('/');
  return IGNORED_SUBDIRS.some((d) => p.endsWith(`/${d}`));
};

/** Файлы дерева (абсолютные пути); exts — массив окончаний или null (все). */
export function walk(root, exts = null, out = [], ignored = IGNORED_DIRS) {
  if (!existsSync(root)) return out;
  for (const name of readdirSync(root)) {
    if (ignored.has(name)) continue;
    const full = join(root, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (!subdirIgnored(full)) walk(full, exts, out, ignored);
    }
    else if (!exts || exts.some((e) => name.endsWith(e))) out.push(full);
  }
  return out;
}

export const rel = (root, file) => relative(root, file).split(sep).join('/');

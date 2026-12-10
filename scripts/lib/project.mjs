// Корень проекта, корень харнесса и чтение манифеста.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HARNESS_MARKER = 'harness: agent-harness';
export const MANIFEST = 'project.yaml';

export const LIB_DIR = dirname(fileURLToPath(import.meta.url));
export const SCRIPTS_DIR = resolve(LIB_DIR, '..');
/** Корень харнесса: в репо — сам репо, в проекте — `.harness/`. */
export const HARNESS_ROOT = resolve(SCRIPTS_DIR, '..');

/** Есть ли в тексте манифеста маркер отдельной незакомментированной строкой. */
export function hasMarker(text) {
  return String(text)
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .some((line) => /^harness:\s*["']?agent-harness["']?\s*(#.*)?$/.test(line.trimEnd()));
}

export function isProjectDir(dir) {
  const file = join(dir, MANIFEST);
  if (!existsSync(file)) return false;
  try {
    return hasMarker(readFileSync(file, 'utf8'));
  } catch {
    return false;
  }
}

/** Ближайший каталог вверх от start с project.yaml и маркером; чужие project.yaml пропускаются. */
export function findProjectRoot(start = process.cwd()) {
  let dir = resolve(start);
  for (;;) {
    if (isProjectDir(dir)) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export function kitVersion(root = HARNESS_ROOT) {
  try {
    return readFileSync(join(root, 'KIT_VERSION'), 'utf8').trim();
  } catch {
    return null;
  }
}

export function harnessFile(...parts) {
  return join(HARNESS_ROOT, ...parts);
}

export function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

/** Разбор project.yaml проекта. Нужен пакет yaml (scripts/node_modules). */
export async function loadManifest(root) {
  const { parse } = await import('yaml');
  return parse(readFileSync(join(root, MANIFEST), 'utf8').replace(/^\uFEFF/, '')) ?? {};
}

/** Путь в объекте по строке 'a.b.c'. */
export function getPath(obj, dotted) {
  return String(dotted).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

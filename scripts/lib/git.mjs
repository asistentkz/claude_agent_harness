// git для проверок: ошибки не печатаются, вызывающий получает null.
import { execFileSync } from 'node:child_process';

export function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).trim();
  } catch {
    return null;
  }
}

/** Точка расхождения с основной веткой; null — основной ветки не видно. */
export function mergeBase(root) {
  const main = ['origin/main', 'main', 'origin/master', 'master'].find((v) => git(['rev-parse', '--verify', '--quiet', v], root));
  return main ? git(['merge-base', main, 'HEAD'], root) : null;
}

/** Файлы, изменённые относительно основной ветки, плюс индекс и рабочее дерево; пути с /. */
export function changedFiles(root, base = mergeBase(root)) {
  const tracked = (base && git(['diff', '--name-only', `${base}..HEAD`], root)) ?? git(['diff', '--name-only', 'HEAD'], root) ?? '';
  const staged = git(['diff', '--name-only', '--cached'], root) ?? '';
  const unstaged = git(['diff', '--name-only'], root) ?? '';
  const untracked = git(['ls-files', '--others', '--exclude-standard'], root) ?? '';
  const all = [tracked, staged, unstaged, untracked].join('\n').split(/\r?\n/).filter(Boolean);
  return [...new Set(all)];
}

/** numstat от точки расхождения до рабочего дерева. */
export function numstat(root, base = mergeBase(root)) {
  return base ? git(['diff', '--numstat', base], root) : null;
}

export function lsFiles(root) {
  const out = git(['ls-files', '-z'], root);
  return out === null ? null : out.split('\0').filter(Boolean);
}

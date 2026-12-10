// Файлы репо для проверок: индекс git плюс новые неигнорируемые; без git — обход дерева.
import { existsSync } from 'node:fs';
import { git } from './git.mjs';
import { walk, rel } from './fsx.mjs';

export function repoFiles(root) {
  const out = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root);
  if (out !== null) return [...new Set(out.split('\0').filter(Boolean))].filter((f) => existsSync(`${root}/${f}`)).sort();
  return walk(root, null, [], new Set(['.git', 'node_modules'])).map((f) => rel(root, f)).sort();
}

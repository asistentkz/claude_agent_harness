// Модуль с экспортами запускает свой CLI, только если его вызвали напрямую.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function isMain(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

/** Значение опции: --name value. */
export function opt(argv, name, fallback = null) {
  const i = argv.indexOf(name);
  return i !== -1 && i + 1 < argv.length ? argv[i + 1] : fallback;
}

/** Позиционные аргументы без опций и их значений. */
export function positionals(argv, valued = []) {
  return argv.filter((a, i) => !a.startsWith('--') && !valued.includes(argv[i - 1]));
}

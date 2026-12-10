// Размер изменения для правила pr-size: кодом считаются только файлы в корнях адаптеров с их code.ext;
// документы, макеты, доска, .harness/ и qa/ не считаются; lock-файлы и данные тестов тоже; тесты — отдельно.
import { matchAny } from './glob.mjs';

/** Общие исключения, независимые от стека. */
export const NOT_COUNTED = [
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb',
  'docs/run-log.md',
];

export const PR_TARGET = 400;
export const PR_CEILING = 500;

function relToAdapter(file, adapter) {
  const root = String(adapter.root ?? '.').replace(/\/+$/, '');
  if (root === '' || root === '.') return file;
  return file.startsWith(`${root}/`) ? file.slice(root.length + 1) : null;
}

/** Служебное проекта: не код, даже если корень адаптера — корень проекта. */
export const NOT_CODE = ['.harness/**', 'docs/**', 'design/**', 'qa/**', '00-status.md'];

/** numstat (`git diff --numstat`) → { code, tests }. adapters — из stacks/index.mjs. */
export function diffSize(numstat, adapters = []) {
  const size = { code: 0, tests: 0 };
  for (const raw of String(numstat ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [a, d, ...rest] = line.split('\t');
    const file = rest.join('\t').split('\\').join('/');
    if (!file || matchAny(file, NOT_COUNTED) || matchAny(file, NOT_CODE)) continue;
    const n = (Number(a) || 0) + (Number(d) || 0);
    let kind = null;
    for (const ad of adapters) {
      const rel = relToAdapter(file, ad);
      if (rel === null) continue;
      if (matchAny(rel, [...(ad.lock ?? []), ...(ad.notCounted ?? [])])) {
        kind = null;
        break;
      }
      if (ad.tests?.isTest?.(rel)) {
        kind = 'tests';
        break;
      }
      if ((ad.code?.ext ?? []).some((e) => rel.endsWith(e)) && !matchAny(rel, ad.code?.skip ?? [])) kind ??= 'code';
    }
    if (kind) size[kind] += n;
  }
  return size;
}

/** Вердикт по размеру: тесты в предел не входят. */
export function checkPrSize({ code, tests }) {
  if (code > PR_CEILING) {
    return { level: 'red', message: `кода ${code} строк — больше жёсткого предела ${PR_CEILING}: раздели изменение` };
  }
  if (code > PR_TARGET && tests === 0) {
    return { level: 'red', message: `кода ${code} строк и ни строки тестов: больше ${PR_TARGET} без тестов не принимается` };
  }
  if (code > PR_TARGET) {
    return { level: 'warn', message: `кода ${code} строк — больше целевых ${PR_TARGET}, лучше разделить` };
  }
  return { level: 'ok', message: `кода ${code} строк, тестов ${tests} (в предел не входят)` };
}

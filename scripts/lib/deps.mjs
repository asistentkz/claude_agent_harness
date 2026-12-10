// Внешние библиотеки ставятся `npm ci` в scripts/ (в проекте — sync-to-project). Нет их — понятное сообщение вместо стектрейса.
import { basename } from 'node:path';
import { HARNESS_ROOT, SCRIPTS_DIR } from './project.mjs';

export function explainMissing(name) {
  console.error('Не установлены библиотеки, на которых держатся проверки.');
  console.error(`Не хватает: ${name}`);
  console.error('');
  console.error('Лечится одной командой:');
  if (basename(HARNESS_ROOT) === '.harness') console.error('  node .harness/scripts/sync-to-project.mjs --deps');
  else {
    console.error(`  cd "${SCRIPTS_DIR}"`);
    console.error('  npm ci');
  }
  console.error('');
  console.error('Не проходит — почти всегда дело в интернете или прокси, а не в харнессе.');
}

/** import с объяснением; при отсутствии пакета — выход с кодом 1. */
export async function dep(name) {
  try {
    return await import(name);
  } catch (e) {
    if (e?.code === 'ERR_MODULE_NOT_FOUND' && String(e.message).includes(name)) {
      explainMissing(name);
      process.exit(1);
    }
    throw e;
  }
}

/** Проверяет набор пакетов заранее, до статических импортов модулей, которые от них зависят. */
export async function ensureDeps(names = ['yaml', 'ajv']) {
  for (const n of names) await dep(n);
}

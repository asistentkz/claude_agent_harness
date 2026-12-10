// Общее для QA-скриптов: проект, манифест, отказ без экрана, хост, последний прогон.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { findProjectRoot, loadManifest } from '../lib/project.mjs';
import { artifactPath } from '../lib/artifacts.mjs';

export const PROSHLA = 'прошла';
export const NE_PODTVERDILOS = 'не подтвердилось';
export const NE_DOSHLI = 'не дошли';

export const argv = process.argv.slice(2);
export const flag = (name) => argv.includes(`--${name}`);
export const opt = (name, def = null) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? def : (argv[i + 1] ?? def);
};

/** Корень и манифест; без экрана — отказ (код 0 при --if-applicable). */
export async function qaProject({ needScreen = true } = {}) {
  const root = findProjectRoot();
  if (!root) {
    console.error('Не нашёл project.yaml со строкой «harness: agent-harness» — запусти из папки проекта.');
    process.exit(1);
  }
  const manifest = await loadManifest(root);
  if (needScreen && (manifest?.frontend?.kind ?? 'none') === 'none') {
    console.log('В проекте нет экрана (frontend.kind: none): QA через экран не применяется, поведение проверяют сквозные HTTP-тесты (шаг 5.1).');
    process.exit(flag('if-applicable') ? 0 : 1);
  }
  return { root, manifest };
}

export const projectPath = (root, key, fallback) => join(root, ...(artifactPath(key) ?? fallback).split('/'));

/** Имя хоста из адреса (схема дописывается, если её нет); не адрес — null. */
export function hostnameOf(u) {
  const s = String(u ?? '').trim();
  if (!s) return null;
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Боевой хост для QA запрещён: сравниваются имена хостов, а не строки адресов. */
export function refuseProd(host, manifest) {
  const h = hostnameOf(host);
  if (h && h === hostnameOf(manifest?.hosts?.prod)) {
    console.error('Это боевой адрес (hosts.prod). QA гоняется только локально или на hosts.test: обход нажимает кнопки живого продукта.');
    process.exit(1);
  }
}

/** Последний (или заданный --den) прогон: { den, runDir } либо выход с сообщением. */
export function latestRun(root) {
  const runsDir = join(root, 'qa', 'runs');
  if (!existsSync(runsDir)) {
    console.error('Нет qa/runs — прогон ещё не делался: node .harness/scripts/qa-run.mjs');
    process.exit(1);
  }
  const den = opt('den') ?? readdirSync(runsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
    .map((d) => d.name)
    .sort()
    .pop();
  if (!den) {
    console.error('В qa/runs нет ни одного прогона.');
    process.exit(1);
  }
  return { den, runDir: join(runsDir, den) };
}

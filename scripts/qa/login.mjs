#!/usr/bin/env node
// Вход в продукт драйвером без агента (docs/arch/qa.md §2.5). Учётные данные из secrets/qa-user.json читает
// только этот модуль; наружу уходит лишь «вход прошёл / не прошёл». Пользователя создаёт CLI каркаса и только в dev/test.
//   node qa/login.mjs --create        создать тестового пользователя (dev/test)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isMain } from '../lib/cli.mjs';
import { artifactPath } from '../lib/artifacts.mjs';
import { findProjectRoot, loadManifest } from '../lib/project.mjs';
import { toolDirs, withPath } from '../lib/tools.mjs';
import { qaDbEnv } from './start-local.mjs';

export const POLYA = { login: 'login_username', password: 'login_password', submit: 'login_submit' };

export const nuzhenVhod = (manifest) => manifest?.auth === 'own-accounts';

const userFile = (root) => join(root, ...(artifactPath('qa_user') ?? 'secrets/qa-user.json').split('/'));

/** Создаёт тестового пользователя командой каркаса (adapter.run.qaUser). Каркас сам откажет вне dev/test. */
export async function sozdatPolzovatelya(root, manifest) {
  if (existsSync(userFile(root))) return { ok: true, uzhe: true };
  const { adaptersFor } = await import('../stacks/index.mjs');
  const backend = (await adaptersFor(manifest)).find((a) => a.run?.qaUser);
  if (!backend) return { ok: false, prichina: 'у стека нет команды создания тестового пользователя (run.qaUser)' };
  // пользователь заводится в той же базе, на которой QA поднимает продукт (start-local)
  // PATH — с папкой рантайма, которую нашёл doctor: тот же php/uv/go, что у шагов ah-check
  const c = backend.run.qaUser;
  const env = { ...process.env, ...withPath(toolDirs([backend])), ...(c.env ?? {}), ...(manifest?.storage?.type === 'postgres' ? qaDbEnv(root) : {}) };
  if (env.APP_ENV && !['dev', 'test'].includes(env.APP_ENV)) return { ok: false, prichina: `APP_ENV=${env.APP_ENV}: тестовый пользователь создаётся только в dev и test` };
  // зависимости стека (steps.deps) — до команды: uv run --no-sync и php artisan без них не стартуют
  for (const d of backend.steps?.deps ?? []) {
    const rd = spawnSync(d.cmd, d.args ?? [], { cwd: join(root, backend.root), env: { ...env, ...(d.env ?? {}) }, encoding: 'utf8', timeout: 10 * 60_000 });
    if (rd.status !== 0) return { ok: false, prichina: `зависимости не поставились: ${[d.cmd, ...(d.args ?? [])].join(' ')} (код ${rd.status ?? '—'})` };
  }
  const r = spawnSync(c.cmd, c.args ?? [], { cwd: join(root, backend.root), env, encoding: 'utf8', timeout: 5 * 60_000 });
  if (r.status !== 0) return { ok: false, prichina: `команда ${[c.cmd, ...(c.args ?? [])].join(' ')} не прошла (код ${r.status})` };
  return existsSync(userFile(root)) ? { ok: true } : { ok: false, prichina: 'команда прошла, но secrets/qa-user.json не появился' };
}

/** Вход через форму: { ok, propushcheno?, prichina? }. Значения из файла не печатаются. */
export async function voyti(drv, { root, manifest }) {
  if (!nuzhenVhod(manifest)) return { ok: true, propushcheno: true };
  const path = manifest?.qa?.login_path;
  if (!path) return { ok: false, prichina: 'в project.yaml нет qa.login_path — некуда идти за входом' };
  const file = userFile(root);
  if (!existsSync(file)) return { ok: false, prichina: 'нет secrets/qa-user.json — создай пользователя: node .harness/scripts/qa/login.mjs --create' };
  let user;
  try {
    user = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { ok: false, prichina: 'secrets/qa-user.json не читается как JSON' };
  }
  if (!user?.login || !user?.password) return { ok: false, prichina: 'в secrets/qa-user.json нет login или password' };
  await drv.idti(path);
  for (const m of Object.values(POLYA)) {
    if (!(await drv.estMetka(m))) return { ok: false, prichina: `страница входа без меток: нет data-qa="${m}"` };
  }
  await drv.zapolnit(POLYA.login, user.login);
  await drv.zapolnit(POLYA.password, user.password);
  user = null;
  await drv.nazhatMetku(POLYA.submit);
  if (await drv.estMetka(POLYA.submit)) return { ok: false, prichina: 'после отправки формы снова страница входа — вход не прошёл' };
  return { ok: true };
}

if (isMain(import.meta.url)) {
  const root = findProjectRoot();
  if (!root) {
    console.error('Не нашёл project.yaml со строкой «harness: agent-harness» — запусти из папки проекта.');
    process.exit(1);
  }
  const manifest = await loadManifest(root);
  if (!process.argv.includes('--create')) {
    console.error('Использование: node .harness/scripts/qa/login.mjs --create');
    process.exit(1);
  }
  if (!nuzhenVhod(manifest)) {
    console.log(`auth: ${manifest?.auth ?? '—'} — вход не нужен, пользователь не создаётся.`);
    process.exit(0);
  }
  const r = await sozdatPolzovatelya(root, manifest);
  console.log(r.ok ? `Тестовый пользователь ${r.uzhe ? 'уже есть' : 'создан'}: secrets/qa-user.json (содержимое читает только драйвер QA).` : `Не вышло: ${r.prichina}`);
  process.exit(r.ok ? 0 : 1);
}

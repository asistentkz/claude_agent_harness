#!/usr/bin/env node
// Установка недостающего окружения командами из doctor (шаг 0.2а). Запускает команды по одной, с предупреждением
// про окно повышения прав; ничего не делает молча. Порядок — по needs (uv раньше python, php раньше php-ext).
// После каждого требования — повторный поиск по известным папкам и PATH: следующее требование видит только что поставленное.
//   node scripts/setup/fresh-env.mjs [id ...]      (без id — всё, чего не хватает)
import { spawnSync } from 'node:child_process';
import { runDoctor, osKey, extendPath, freshEnvOutcome, orderByNeeds } from '../doctor.mjs';
import { findProjectRoot, loadManifest } from '../lib/project.mjs';

const root = findProjectRoot();
const manifest = root ? await loadManifest(root).catch(() => null) : null;
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const before = await runDoctor({ manifest });
extendPath(before.found);
const wanted = (m) => !only.length || only.includes(m.id);
const todo = orderByNeeds(before.missing.filter(wanted));
if (!todo.length) {
  console.log('Ставить нечего — всё на месте.');
  process.exit(0);
}

const os = osKey(process.platform);
let failed = 0;
const done = new Set();
for (const planned of todo) {
  // повторный осмотр: после прошлой установки требование могло найтись само, а команды — получить {scripts}
  const now = await runDoctor({ manifest });
  extendPath(now.found);
  const m = now.missing.find((x) => x.id === planned.id);
  if (!m) {
    console.log(`[ok] ${planned.id}: уже на месте`);
    continue;
  }
  if (m.needs && !done.has(m.needs) && now.missing.some((x) => x.id === m.needs)) {
    console.log(`[!!] ${m.id}: сначала нужен ${m.needs} — он не поставился, ${m.id} пропускаю`);
    failed += 1;
    continue;
  }
  if (!m.install.length) {
    console.log(`[!!] ${m.id}: команды установки для этой ОС нет — ${m.why}`);
    failed += 1;
    continue;
  }
  let ok = true;
  for (const [i, c] of m.install.entries()) {
    if (os === 'windows' && /^winget\b/.test(c)) console.log('Сейчас может появиться окно с вопросом о правах — нажми «Да».');
    if (/^sudo\b/.test(c)) console.log('Команда попросит пароль от компьютера — его вводит человек в терминале, не в чат.');
    console.log(`> ${c}`);
    // свой скрипт харнесса — node без оболочки (installSpawn в doctor); прочие команды — строкой через оболочку
    const s = m.spawn?.[i] ?? { file: c, args: [], shell: true };
    if (s.error) console.log(`[!!] ${m.id}: ${s.error}`);
    const r = s.error ? { status: 1 } : spawnSync(s.file, s.args, { shell: s.shell, stdio: 'inherit' });
    if (r.status !== 0) {
      console.log(`[!!] ${m.id}: команда не прошла. Запусти её вручную${os === 'windows' ? ' от имени администратора' : ''}: ${c}`);
      failed += 1;
      ok = false;
      break;
    }
  }
  if (ok) done.add(m.id);
  if (m.postInstall) console.log(`   ${m.postInstall}`);
}

const after = await runDoctor({ manifest });
extendPath(after.found);
for (const l of after.lines) console.log(`  ${l}`);
const outcome = freshEnvOutcome(after, failed);
for (const l of outcome.lines) console.log(l);
process.exit(outcome.code);

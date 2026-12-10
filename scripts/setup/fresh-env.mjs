#!/usr/bin/env node
// Установка недостающего окружения командами из doctor (шаг 0.2а). Запускает команды по одной, с предупреждением
// про окно повышения прав; ничего не делает молча. После установки ищет программы по известным папкам.
//   node scripts/setup/fresh-env.mjs [id ...]      (без id — всё, чего не хватает)
import { spawnSync } from 'node:child_process';
import { runDoctor, osKey, extendPath, freshEnvOutcome } from '../doctor.mjs';
import { findProjectRoot, loadManifest } from '../lib/project.mjs';

const root = findProjectRoot();
const manifest = root ? await loadManifest(root).catch(() => null) : null;
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const before = await runDoctor({ manifest });
const todo = before.missing.filter((m) => !only.length || only.includes(m.id));
if (!todo.length) {
  console.log('Ставить нечего — всё на месте.');
  process.exit(0);
}

const os = osKey(process.platform);
let failed = 0;
for (const m of todo) {
  if (!m.install.length) {
    console.log(`[!!] ${m.id}: команды установки для этой ОС нет — ${m.why}`);
    failed += 1;
    continue;
  }
  for (const c of m.install) {
    if (os === 'windows' && /^winget\b/.test(c)) console.log('Сейчас может появиться окно с вопросом о правах — нажми «Да».');
    if (/^sudo\b/.test(c)) console.log('Команда попросит пароль от компьютера — его вводит человек в терминале, не в чат.');
    console.log(`> ${c}`);
    const r = spawnSync(c, { shell: true, stdio: 'inherit' });
    if (r.status !== 0) {
      console.log(`[!!] ${m.id}: команда не прошла. Запусти её вручную${os === 'windows' ? ' от имени администратора' : ''}: ${c}`);
      failed += 1;
      break;
    }
  }
  if (m.postInstall) console.log(`   ${m.postInstall}`);
}

const after = await runDoctor({ manifest });
extendPath(after.found);
for (const l of after.lines) console.log(`  ${l}`);
const outcome = freshEnvOutcome(after, failed);
for (const l of outcome.lines) console.log(l);
process.exit(outcome.code);

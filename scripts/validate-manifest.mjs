#!/usr/bin/env node
// Проверка project.yaml: форма и перекрёстные правила. Код 1 — ошибки (или предупреждения с --strict).
//   node validate-manifest.mjs [путь] [--json] [--strict] [--phase <шаг>] [--migrate]
import { existsSync, readFileSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ensureDeps } from './lib/deps.mjs';
import { MANIFEST, findProjectRoot } from './lib/project.mjs';

await ensureDeps(['yaml', 'ajv']);
const YAML = await import('yaml');
const { validateManifest, SUPPORTED_SCHEMA_VERSION } = await import('./lib/manifest.mjs');
const { migrate } = await import('./lib/manifest-migrations.mjs');

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const phaseIdx = argv.indexOf('--phase');
const phase = phaseIdx !== -1 ? argv[phaseIdx + 1] : null;
const positional = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--phase');

function locate() {
  if (positional[0]) return resolve(positional[0]);
  const root = findProjectRoot();
  return join(root ?? process.cwd(), MANIFEST);
}

const file = locate();
const json = flag('--json');

function out(result) {
  const strictRed = flag('--strict') && result.warnings.length > 0;
  const code = result.ok && !strictRed ? 0 : 1;
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exit(code);
  }
  console.log(`Манифест: ${file}`);
  for (const e of result.errors) console.log(`  [${e.code}] ${e.field}: ${e.message}`);
  for (const w of result.warnings) console.log(`  [warn] ${w.code} ${w.field}: ${w.message}`);
  if (result.ok && !result.warnings.length) console.log('  без замечаний');
  console.log('');
  if (code === 0) console.log(`ЗЕЛЁНЫЙ${result.warnings.length ? ` (предупреждений: ${result.warnings.length})` : ''}`);
  else console.log(strictRed && result.ok ? 'КРАСНЫЙ — предупреждения в строгом режиме (--strict)' : 'КРАСНЫЙ — исправь перечисленное');
  process.exit(code);
}

if (!existsSync(file)) {
  out({ ok: false, errors: [{ code: 'E1', field: 'project.yaml', message: `Нет файла ${file}: это не проект харнесса (запусти из папки проекта или передай путь)` }], warnings: [] });
}

let manifest;
const text = readFileSync(file, 'utf8').replace(/^﻿/, '');
try {
  manifest = YAML.parse(text);
} catch (e) {
  out({ ok: false, errors: [{ code: 'E2', field: 'project.yaml', message: `project.yaml не читается как YAML: ${String(e.message).split('\n')[0]}` }], warnings: [] });
}

const target = SUPPORTED_SCHEMA_VERSION();
if (flag('--migrate')) {
  const from = manifest?.schema_version;
  if (!Number.isInteger(from) || from >= target) {
    console.log(`Миграция не нужна: schema_version ${from ?? '—'}, харнесс понимает ${target}.`);
    process.exit(0);
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  copyFileSync(file, `${file}.bak-${stamp}`);
  const doc = YAML.parseDocument(text);
  const next = migrate(manifest, target);
  for (const [k, v] of Object.entries(next)) doc.set(k, v);
  for (const k of Object.keys(manifest)) if (!(k in next)) doc.delete(k);
  const { writeFileSync } = await import('node:fs');
  writeFileSync(file, doc.toString());
  console.log(`Манифест переведён с версии ${from} на ${target}; копия — ${file}.bak-${stamp}`);
  process.exit(0);
}

const profilFile = join(dirname(file), 'design', 'profil.md');
const profil = existsSync(profilFile) ? readFileSync(profilFile, 'utf8') : null;
const result = validateManifest(manifest, { phase, profil });
if (Number.isInteger(manifest?.schema_version) && manifest.schema_version < target) {
  result.warnings.push({ code: 'W0', field: 'schema_version', message: `Манифест старой версии ${manifest.schema_version}: запусти validate-manifest --migrate` });
}
out(result);

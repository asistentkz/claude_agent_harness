#!/usr/bin/env node
// Парность код ↔ тест: у изменённого файла кода есть парный тест (правило test-coverage).
//   node test-pairing.mjs [--json]
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isMain } from './lib/cli.mjs';
import { changedFiles } from './lib/git.mjs';
import { matchAny } from './lib/glob.mjs';
import { findProjectRoot, loadManifest } from './lib/project.mjs';
import { Report, finish } from './lib/report.mjs';
import { walk, rel } from './lib/fsx.mjs';

const inData = (relPath, data) => data.some((d) => {
  const seg = d.replace(/\/+$/, '');
  return relPath === seg || relPath.startsWith(`${seg}/`) || relPath.includes(`/${seg}/`);
});

/** Файлы кода адаптера среди изменённых: [{ file, rel }] (rel — от корня адаптера). */
export function codeFiles(changed, adapter, root) {
  const base = String(adapter.root ?? '.').replace(/\/+$/, '');
  const out = [];
  for (const f of changed) {
    const p = f.split('\\').join('/');
    const r = base && base !== '.' ? (p.startsWith(`${base}/`) ? p.slice(base.length + 1) : null) : p;
    if (r === null) continue;
    if (!adapter.code.ext.some((e) => r.endsWith(e))) continue;
    if (matchAny(r, adapter.code.skip) || adapter.tests.isTest(r) || inData(r, adapter.tests.data)) continue;
    if (!existsSync(join(root, ...p.split('/')))) continue;
    out.push({ file: p, rel: r });
  }
  return out;
}

/** Проверка парности; report — Report. Адаптер без тестовых кандидатов (tests.pairing: false) пропускается. */
export function checkPairing(root, adapters, report, changed = changedFiles(root)) {
  let total = 0;
  for (const ad of adapters) {
    if (ad.tests?.pairing === false) continue;
    const base = String(ad.root ?? '.');
    const files = codeFiles(changed, ad, root).filter(({ rel: r }) => ad.tests.candidates(r).length > 0);
    total += files.length;
    if (!files.length) continue;
    const adRoot = join(root, ...base.split('/'));
    const tests = walk(adRoot, ad.code.ext).map((f) => rel(adRoot, f)).filter((f) => ad.tests.isTest(f));
    let index = null;
    for (const { file, rel: r } of files) {
      const cands = ad.tests.candidates(r);
      if (cands.some((c) => existsSync(join(adRoot, ...c.split('/'))))) continue;
      index ??= tests.map((t) => ({ t, text: readFileSync(join(adRoot, ...t.split('/')), 'utf8') }));
      const name = basename(r).replace(/\.\w+$/, '');
      const nameRe = new RegExp(`\\b${name.replace(/[^\w]/g, '\\$&')}\\b`);
      const mention = index.find((x) => nameRe.test(x.text));
      if (mention) {
        report.warn(`тест для ${file} лежит не там, где ожидается`, { where: `${base}/${mention.t}`, hint: `ожидалось: ${base}/${cands[0] ?? '—'}` });
        continue;
      }
      report.error(`у изменённого файла нет теста: ${file}`, {
        rule: 'test-coverage',
        hint: cands.length ? `создай ${base}/${cands[0]}; тест пишется в той же задаче, что код` : 'добавь тест в той же задаче',
      });
    }
  }
  if (!total) report.note('изменённого кода нет — проверять нечего');
  else report.note(`изменённых файлов кода: ${total}`);
  return report;
}

if (isMain(import.meta.url)) {
  const root = findProjectRoot();
  // голый `node --test` в репо харнесса подхватывает этот файл по имени test-*.mjs: вне проекта — не тест
  if (!root && process.env.NODE_TEST_CONTEXT) process.exit(0);
  if (!root) {
    console.error('Не нашёл project.yaml со строкой «harness: agent-harness» — запусти из папки проекта.');
    process.exit(1);
  }
  const { adaptersFor } = await import('./stacks/index.mjs');
  const report = checkPairing(root, await adaptersFor(await loadManifest(root)), new Report('Парность код / тест'));
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ ok: report.ok, errors: report.errors, warnings: report.warnings })}\n`);
    process.exit(report.ok ? 0 : 1);
  }
  report.print();
  finish(report.ok, 'у изменённого кода есть тесты');
}

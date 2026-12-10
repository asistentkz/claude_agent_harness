#!/usr/bin/env node
// Ключи переводов совпадают между языками project.languages (правило l10n-parity). Один язык — нечего сверять.
//   node l10n-parity.mjs [--json]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './lib/cli.mjs';
import { globToRegExp } from './lib/glob.mjs';
import { findProjectRoot, loadManifest } from './lib/project.mjs';
import { Report, finish } from './lib/report.mjs';
import { walk, rel } from './lib/fsx.mjs';

function flatKeys(obj, prefix = '', out = new Set()) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatKeys(v, key, out);
    else out.add(key);
  }
  return out;
}

export function l10nParity(root, adapters, manifest, report) {
  const langs = manifest?.languages ?? [];
  if (langs.length < 2) {
    report.note('один язык — сверять нечего');
    return { report, skipped: true };
  }
  for (const ad of adapters.filter((a) => a.l10n)) {
    const base = join(root, ...String(ad.root ?? '.').split('/'));
    const re = globToRegExp(ad.l10n.glob);
    const files = walk(base, ['.json']).map((f) => rel(base, f)).filter((r) => re.test(r));
    const byLang = new Map();
    for (const lang of langs) {
      const f = files.find((r) => r.split('/').pop().replace(/\.json$/, '') === lang);
      if (!f) {
        report.error(`нет файла переводов для языка ${lang}`, { where: `${ad.root}/${ad.l10n.glob}`, rule: 'l10n-parity', hint: `создай ${lang}.json рядом с остальными` });
        continue;
      }
      try {
        byLang.set(lang, { f, keys: flatKeys(JSON.parse(readFileSync(join(base, ...f.split('/')), 'utf8'))) });
      } catch (e) {
        report.error(`файл переводов не читается как JSON: ${e.message}`, { where: `${ad.root}/${f}`, rule: 'l10n-parity' });
      }
    }
    const union = new Set([...byLang.values()].flatMap((v) => [...v.keys]));
    for (const [lang, { f, keys }] of byLang) {
      const miss = [...union].filter((k) => !keys.has(k));
      if (miss.length) report.error(`в ${lang} нет ключей: ${miss.slice(0, 10).join(', ')}${miss.length > 10 ? ` и ещё ${miss.length - 10}` : ''}`, { where: `${ad.root}/${f}`, rule: 'l10n-parity' });
    }
    if (!existsSync(base)) report.note(`каталога ${ad.root} нет`);
  }
  return { report, skipped: false };
}

if (isMain(import.meta.url)) {
  const root = findProjectRoot();
  if (!root) {
    console.error('Не нашёл project.yaml со строкой «harness: agent-harness» — запусти из папки проекта.');
    process.exit(1);
  }
  const manifest = await loadManifest(root);
  const { adaptersFor } = await import('./stacks/index.mjs');
  const { report } = l10nParity(root, await adaptersFor(manifest), manifest, new Report('Переводы'));
  report.print();
  finish(report.ok, 'ключи переводов совпадают');
}

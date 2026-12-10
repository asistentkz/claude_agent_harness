#!/usr/bin/env node
// Разметка экранов: метки data-qa, цвета из токенов, тексты через переводы (правила data-qa-labels, design-tokens).
//   node ui-lint.mjs [--file <путь>] [--json]
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { isMain, opt } from './lib/cli.mjs';
import { globToRegExp, matchAny } from './lib/glob.mjs';
import { findProjectRoot, loadManifest } from './lib/project.mjs';
import { Report, finish } from './lib/report.mjs';
import { walk, rel } from './lib/fsx.mjs';

const INTERACTIVE = /<(button|a\s[^>]*\bhref\b|input|select|textarea)\b[^>]*>/gi;
const COLOR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;
const PARTIAL = /(^|\/)(partials?|layouts?|components?)\/|(^|\/)_[^/]+$|(^|\/)(layout|base)\.[^/]+$/;

const lineOf = (text, index) => text.slice(0, index).split('\n').length;
const stripTemplate = (s) => s.replace(/\{\{[\s\S]*?\}\}/g, '');

/** Проверка одного файла разметки. */
export function lintMarkup(text, where, { multiLang = false } = {}, report, screens = new Map()) {
  const isPartial = PARTIAL.test(where);
  const screen = /data-qa\s*=\s*["'](screen_[\w-]+)["']/.exec(text);
  if (!isPartial) {
    if (!screen) {
      report.error('на корне страницы нет метки data-qa="screen_<имя>"', { where, rule: 'data-qa-labels', hint: 'добавь data-qa="screen_<слаг>" на корневой элемент экрана' });
    } else if (screens.has(screen[1]) && screens.get(screen[1]) !== where) {
      report.error(`метка ${screen[1]} уже есть в ${screens.get(screen[1])}`, { where, rule: 'data-qa-labels', hint: 'имя экрана уникально в проекте' });
    } else screens.set(screen[1], where);
  }
  for (const m of text.matchAll(INTERACTIVE)) {
    const tag = m[0];
    if (/\bdata-qa\s*=/.test(tag) || /type\s*=\s*["']hidden["']/i.test(tag)) continue;
    report.error(`элемент без data-qa: ${tag.slice(0, 60)}${tag.length > 60 ? '…' : ''}`, { where: `${where}:${lineOf(text, m.index)}`, rule: 'data-qa-labels' });
  }
  text.split('\n').forEach((line, i) => {
    const inStyle = /style\s*=\s*["'][^"']*$|style\s*=\s*["'][^"']*["']/.test(line) || /<style/i.test(line);
    if (inStyle && COLOR.test(line)) report.error('цвет числом в разметке — бери токен дизайн-системы', { where: `${where}:${i + 1}`, rule: 'design-tokens' });
  });
  if (multiLang) {
    const body = stripTemplate(text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ''));
    for (const m of body.matchAll(/>([^<>]*[A-Za-zА-Яа-яЁё]{2,}[^<>]*)</g)) {
      report.error(`зашитый текст «${m[1].trim().slice(0, 40)}» — при нескольких языках тексты идут через переводы`, { where, rule: 'l10n-parity' });
      break;
    }
  }
  return report;
}

/** Проверка файла стилей: цвета числом допустимы только в объявлении токена (--имя: …). */
export function lintStyles(text, where, report) {
  text.split('\n').forEach((line, i) => {
    if (!COLOR.test(line) || /^\s*--[\w-]+\s*:/.test(line) || /^\s*(\/\*|\*)/.test(line)) return;
    report.error('цвет числом вне токенов — используй var(--…) из дизайн-системы', { where: `${where}:${i + 1}`, rule: 'design-tokens' });
  });
  return report;
}

export function uiLint(root, adapters, manifest, report, { file = null } = {}) {
  const multiLang = (manifest?.languages ?? []).length > 1;
  const screens = new Map();
  let count = 0;
  for (const ad of adapters.filter((a) => a.ui)) {
    const base = join(root, ...String(ad.root ?? '.').split('/'));
    const pageRe = globToRegExp(ad.ui.pages);
    const styleRe = ad.ui.styles ? globToRegExp(ad.ui.styles) : null;
    const all = walk(base, [...ad.ui.ext, '.css']).map((f) => rel(base, f)).filter((r) => !matchAny(r, ad.code.skip));
    const targets = file ? all.filter((r) => resolve(base, r) === resolve(file)) : all;
    for (const r of targets) {
      const where = `${ad.root}/${r}`;
      const text = readFileSync(join(base, ...r.split('/')), 'utf8');
      if (pageRe.test(r)) {
        lintMarkup(text, where, { multiLang }, report, screens);
        count += 1;
      } else if (styleRe?.test(r) && !/tokens?\.css$/.test(r)) {
        lintStyles(text, where, report);
        count += 1;
      }
    }
  }
  report.note(count ? `файлов разметки и стилей: ${count}` : 'файлов разметки нет');
  return report;
}

if (isMain(import.meta.url)) {
  const root = findProjectRoot();
  if (!root) {
    console.error('Не нашёл project.yaml со строкой «harness: agent-harness» — запусти из папки проекта.');
    process.exit(1);
  }
  const manifest = await loadManifest(root);
  const { adaptersFor } = await import('./stacks/index.mjs');
  const fileArg = opt(process.argv, '--file');
  const report = uiLint(root, await adaptersFor(manifest), manifest, new Report('Разметка экранов'), {
    file: fileArg && existsSync(fileArg) ? resolve(fileArg) : fileArg ? resolve(root, relative(root, fileArg)) : null,
  });
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ ok: report.ok, errors: report.errors })}\n`);
    process.exit(report.ok ? 0 : 1);
  }
  report.print();
  finish(report.ok, 'разметка в порядке');
}

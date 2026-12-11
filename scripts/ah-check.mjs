#!/usr/bin/env node
// Единая проверка проекта: один вердикт локально и в CI. Агент вердикт не пересматривает. Файлов не пишет.
//   node ah-check.mjs [--json] [--ci] [--delivery] [--clean-clone] [--fast]
// Шаги: manifest → шаги стека (deps, [--ci: migrate up-down-up], format, lint, types, testdb, test, build, audit) → secrets → pairing → pr-size → rules → l10n → ui → links
//   → exceptions (исключения аудита, добавленные в ветке) → pack (свежесть .harness-pack) → qa (только --delivery).
// --fast — только manifest, ui, l10n: без стека и сети (стоп-хук ah-stop-check).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureDeps } from './lib/deps.mjs';
import { MANIFEST, SCRIPTS_DIR, findProjectRoot } from './lib/project.mjs';
import { Report, paint } from './lib/report.mjs';
import { exec, isMissingTool } from './lib/exec.mjs';
import { git, mergeBase, numstat } from './lib/git.mjs';
import { diffSize, checkPrSize } from './lib/diff.mjs';
import { evaluate } from './lib/expr.mjs';
import { BOARD, ICONS, boardRows, splitLines } from './lib/board.mjs';
import { envValue } from './qa/start-local.mjs';

const argv = process.argv.slice(2);
const JSON_OUT = argv.includes('--json');
const CI = argv.includes('--ci') || process.env.CI === 'true';
const DELIVERY = argv.includes('--delivery');
// чистый клон поставки: прогонов qa/runs нет по построению (не коммитятся)
const CLEAN_CLONE = argv.includes('--clean-clone') || CI;
const FAST = argv.includes('--fast') && !DELIVERY;

const root = findProjectRoot();
if (!root) {
  const msg = 'Это не проект харнесса: не нашёл project.yaml со строкой «harness: agent-harness». Запусти из папки проекта.';
  if (JSON_OUT) process.stdout.write(`${JSON.stringify({ ok: false, steps: [{ name: 'manifest', status: 'red', message: msg }] })}\n`);
  else console.error(msg);
  process.exit(1);
}

await ensureDeps(['yaml', 'ajv']);
const YAML = await import('yaml');
const { validateManifest } = await import('./lib/manifest.mjs');
const { adaptersFor } = await import('./stacks/index.mjs');
const { runSteps, migrateCycle } = await import('./check/steps.mjs');
const { scanSecrets } = await import('./secret-scan.mjs');
const { checkPairing } = await import('./test-pairing.mjs');
const { uiLint } = await import('./ui-lint.mjs');
const { l10nParity } = await import('./l10n-parity.mjs');
const { checkLinks } = await import('./check-links.mjs');

const steps = [];
const add = (name, status, message, output) => steps.push({ name, status, message, ...(output ? { output } : {}) });
const fromReport = (name, report, okMsg) => {
  if (!report.ok) {
    add(name, 'red', report.errors.map((e) => `${e.message}${e.where ? ` (${e.where})` : ''}${e.rule ? ` [rule:${e.rule}]` : ''}`).join('\n'));
  } else if (report.warnings.length) {
    add(name, 'warn', report.warnings.map((w) => `${w.message}${w.where ? ` (${w.where})` : ''}`).join('\n'));
  } else add(name, 'ok', okMsg);
};

/** Значения из .env не попадают в вывод. */
function secretValues() {
  const f = join(root, '.env');
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split(/\r?\n/)
    .map((l) => /^\s*(?:export\s+)?[A-Za-z_][\w]*\s*=\s*["']?(.*?)["']?\s*$/.exec(l)?.[1] ?? '')
    .filter((v) => v.length >= 6);
}
// строки подключения из окружения (CI задаёт их не в .env) — тоже не в вывод
const SECRETS = [...secretValues(), ...['DATABASE_URL', 'TEST_DATABASE_URL', 'QA_DATABASE_URL'].map((n) => process.env[n] ?? '').filter((v) => v.length >= 6)];
const mask = (s) => SECRETS.reduce((t, v) => t.split(v).join('***'), String(s ?? ''));

// ---- manifest ---------------------------------------------------------------

let manifest = null;
try {
  manifest = YAML.parse(readFileSync(join(root, MANIFEST), 'utf8').replace(/^﻿/, '')) ?? {};
} catch (e) {
  add('manifest', 'red', `project.yaml не читается как YAML: ${String(e.message).split('\n')[0]}`);
}
if (manifest) {
  const profilFile = join(root, 'design', 'profil.md');
  const v = validateManifest(manifest, { phase: DELIVERY ? '6.2' : null, profil: existsSync(profilFile) ? readFileSync(profilFile, 'utf8') : null });
  if (!v.ok) add('manifest', 'red', v.errors.map((e) => `[${e.code}] ${e.field}: ${e.message}`).join('\n'));
  else if (v.warnings.length) add('manifest', 'warn', v.warnings.map((w) => `[${w.code}] ${w.message}`).join('\n'));
  else add('manifest', 'ok', 'project.yaml без замечаний');
}

// ---- стек ------------------------------------------------------------------

let adapters = [];
try {
  adapters = manifest ? await adaptersFor(manifest) : [];
} catch (e) {
  add('stack', 'red', `${e.message} — см. validate-manifest`);
}

const present = [];
for (const ad of adapters) {
  const base = join(root, ...String(ad.root).split('/'));
  if (ad.detect.some((d) => existsSync(join(base, ...d.split('/'))))) present.push(ad);
  else if (!FAST) add(`${ad.id}:detect`, 'red', `каркас ${ad.id} не найден: нет ${ad.root}/${ad.detect.join(` или ${ad.root}/`)} (шаг 0.3, ah-repo)`);
}

const backendPresent = FAST ? [] : present.filter((a) => a.steps);
const postgres = manifest?.storage?.type === 'postgres';

if (backendPresent.length) {
  const testDbUrl = postgres ? envValue(root, 'TEST_DATABASE_URL') || null : null;
  // в CI — миграции с нуля сразу после зависимостей, до остальных шагов, и только на тестовой базе (migrateCycle)
  const ciMigrations = (ad, ctx) => (CI && postgres && ad.run?.migrate ? migrateCycle(ad, { ...ctx, root, exec, testDbUrl }) : []);
  for (const r of await runSteps(backendPresent, { root, exec, ci: CI, delivery: DELIVERY, postgres, testDbUrl, afterDeps: ciMigrations })) steps.push(r);
}

// ---- secrets ----------------------------------------------------------------

if (!FAST) {
  const gl = await exec('gitleaks', ['detect', '--no-banner', '--redact', '--source', '.'], { cwd: root, timeoutMs: 5 * 60_000 });
  if (!isMissingTool(gl)) {
    if (gl.code === 0) add('secrets', 'ok', 'gitleaks: утечек не найдено');
    else add('secrets', 'red', 'gitleaks нашёл похожее на секрет — смотри вывод [rule:no-secrets-in-code]', gl.stdout + gl.stderr);
  } else {
    // в запасной поиск не идут только зависимости и кеши адаптера (secretScanSkip); code.skip — это про парность и размер
    const skip = present.flatMap((a) => (a.secretScanSkip ?? []).map((g) => (a.root && a.root !== '.' ? `${a.root}/${g}` : g)));
    const rep = scanSecrets(root, new Report('secrets'), { skip });
    fromReport('secrets', rep, 'секретов не найдено (gitleaks не установлен — запасной поиск)');
  }
}

// ---- pairing, pr-size -------------------------------------------------------

if (!FAST) fromReport('pairing', checkPairing(root, present, new Report('pairing')), 'у изменённого кода есть тесты');

if (!FAST) {
  const base = mergeBase(root);
  if (!base) add('pr-size', 'warn', 'основной ветки не видно — размер изменения не проверен');
  else {
    const verdict = checkPrSize(diffSize(numstat(root, base) ?? '', present));
    add('pr-size', verdict.level, `${verdict.message}${verdict.level === 'red' ? ' [rule:pr-size]' : ''}`);
  }
}

// ---- rules ------------------------------------------------------------------

if (manifest && !FAST) {
  const index = JSON.parse(readFileSync(new URL('../schema/rules-index.json', import.meta.url), 'utf8')).rules;
  const bad = [];
  let declared = 0;
  for (const [id, decl] of Object.entries(manifest.rules ?? {})) {
    declared += 1;
    const rule = index.find((r) => r.id === id);
    const fileCheck = /^file-exists:(.+)$/.exec(rule?.checker ?? '');
    if (decl?.status === 'done' && fileCheck && !existsSync(join(root, ...fileCheck[1].split('/')))) {
      bad.push(`правило ${id} отмечено done, а файла ${fileCheck[1]} нет`);
    }
  }
  const applicable = index.filter((r) => evaluate(r.applies_when, manifest)).length;
  if (bad.length) add('rules', 'red', bad.join('\n'));
  else add('rules', 'ok', `применимых правил: ${applicable}, объявлено: ${declared}`);
}

// ---- l10n, ui, links --------------------------------------------------------

if (manifest) {
  const { report, skipped } = l10nParity(root, present, manifest, new Report('l10n'));
  if (skipped) add('l10n', 'skip', 'один язык в project.languages — сверять нечего');
  else fromReport('l10n', report, 'ключи переводов совпадают');
}

if (present.some((a) => a.ui)) fromReport('ui', uiLint(root, present, manifest, new Report('ui')), 'метки data-qa и токены на месте');
else add('ui', 'skip', 'экрана нет (frontend.kind: none)');

if (existsSync(join(root, 'docs')) && !FAST) {
  const { broken } = checkLinks(root);
  if (broken.length) add('links', 'red', broken.map((b) => `${b.where}: ${b.target} — ${b.why}`).join('\n'));
  else add('links', 'ok', 'битых ссылок нет');
}

// ---- exceptions: исключения аудита, добавленные в ветке (для описания PR и ah-security) ----------

if (!FAST && existsSync(join(root, 'security-exceptions.yaml'))) {
  const base = mergeBase(root);
  const ids = (text) => {
    try {
      const list = YAML.parse(String(text ?? '').replace(/^﻿/, ''));
      return Array.isArray(list) ? list.filter((e) => e && typeof e === 'object') : [];
    } catch {
      return [];
    }
  };
  const now = ids(readFileSync(join(root, 'security-exceptions.yaml'), 'utf8'));
  const was = new Set(ids(base ? git(['show', `${base}:security-exceptions.yaml`], root) : '').map((e) => e.id));
  const added = now.filter((e) => !was.has(e.id));
  if (base && added.length) {
    add('exceptions', 'warn', `в ветке добавлены исключения аудита: ${added.map((e) => `${e.id} (${e.package ?? '?'}, до ${e.expires ?? '?'})`).join('; ')} — назови их в описании PR; ah-security отмечает каждое`);
  }
}

// ---- pack: пакет контекста задачи не устарел ------------------------------------

if (!FAST) {
  if (CI) add('pack', 'skip', 'в CI пакета контекста нет');
  else if (!existsSync(join(root, '.harness-pack'))) add('pack', 'skip', 'пакета контекста нет — его собирает прогон задачи');
  else {
    const r = await exec(process.execPath, [join(SCRIPTS_DIR, 'context-pack.mjs'), '--check'], { cwd: root });
    const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim();
    if (r.code === 0) add('pack', 'ok', out.split('\n').pop() || 'пакет свежий');
    else add('pack', 'red', 'пакет контекста устарел: документы поменялись после сборки — пересобери (context-pack.mjs <номер>)', out);
  }
}

// ---- qa: годность отчёта QA к поставке (только --delivery) --------------------------

// Решение доски главнее: 5.3 ⏭/➖ (MVP по манифесту или человек) — skip с причиной. qa/runs/ не коммитится:
// в чистом клоне (--clean-clone, CI) при 5.3 ✅ прогона нет по построению — skip; в рабочей копии это красный.
if (DELIVERY) {
  const boardFile = join(root, BOARD);
  const qaRow = existsSync(boardFile) ? boardRows(splitLines(readFileSync(boardFile, 'utf8'))).find((r) => r.step === '5.3') : null;
  const hasRuns = existsSync(join(root, 'qa', 'runs'));
  if ((manifest?.frontend?.kind ?? 'none') === 'none') add('qa', 'skip', 'экрана нет — QA через экран не применяется (поведение проверяют сквозные тесты 5.1)');
  else if (qaRow && [ICONS.skip, ICONS.na].includes(qaRow.status)) {
    add('qa', 'skip', `5.3 на доске ${qaRow.status}${qaRow.proof ? ` (${qaRow.proof})` : ''} — QA через экран не проводился по решению доски`);
  } else if (qaRow?.status === ICONS.done && !hasRuns && CLEAN_CLONE) {
    add('qa', 'skip', 'qa/runs нет — чистый клон (прогоны QA не коммитятся): годность отчёта QA проверяется в рабочей копии — запусти там ah-check --delivery');
  } else if (qaRow?.status === ICONS.done && !hasRuns) {
    add('qa', 'red', '5.3 ✅, но нет прогона QA (qa/runs) — запусти /ah-qa или проверь в рабочей копии; чистый клон поставки запускай с --clean-clone');
  } else {
    const r = await exec(process.execPath, [join(SCRIPTS_DIR, 'qa-report.mjs'), '--verify', '--if-applicable'], { cwd: root });
    const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim();
    if (r.code === 0) add('qa', 'ok', out.split('\n').filter(Boolean).pop() || 'отчёт QA годится к поставке');
    else add('qa', 'red', 'отчёт QA к поставке не годится (ловушка, устаревшие сценарии, «не дошли» больше трети или прогон на другом коммите)', out);
  }
}

// ---- вывод ------------------------------------------------------------------

for (const s of steps) {
  s.message = mask(s.message);
  if (s.output) s.output = mask(s.output);
}
const ok = !steps.some((s) => s.status === 'red');

if (JSON_OUT) {
  process.stdout.write(`${JSON.stringify({ ok, steps }, null, 2)}\n`);
  process.exit(ok ? 0 : 1);
}

const MARK = { ok: paint('green', '✓'), warn: paint('yellow', '⚠'), red: paint('red', '✗'), skip: paint('dim', '–') };
for (const s of steps) {
  const [first, ...rest] = s.message.split('\n');
  console.log(`${MARK[s.status]} ${s.name} — ${first}`);
  for (const l of rest) console.log(`    ${l}`);
  if (s.status === 'red' && s.output) console.log(paint('dim', s.output.split('\n').map((l) => `    | ${l}`).join('\n')));
}
console.log('');
if (ok) {
  const warns = steps.filter((s) => s.status === 'warn').length;
  console.log(paint('green', `ЗЕЛЁНЫЙ${warns ? ` (предупреждений: ${warns})` : ''}`));
} else {
  const red = [...new Set(steps.filter((s) => s.status === 'red').map((s) => s.name))];
  console.log(paint('red', `КРАСНЫЙ — не прошло: ${red.join(', ')}`));
  console.log(paint('dim', 'Вердикт не оспаривается: починить или остановиться (⛔ на доске).'));
}
process.exit(ok ? 0 : 1);

#!/usr/bin/env node
// Осмотр машины: обязательное окружение по манифесту и команда установки для текущей ОС (критерий 9).
//   node doctor.mjs [--install] [--json]
//   node doctor.mjs --qa        — пробный запуск Chrome через playwright-core, как его запускает драйвер QA
// Без project.yaml проверяется минимум: git, Node ≥ 20, gh и вход в него (gh auth status).
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isMain } from './lib/cli.mjs';
import { exec as realExec, isMissingTool } from './lib/exec.mjs';
import { findProjectRoot, loadManifest, SCRIPTS_DIR } from './lib/project.mjs';
import { cmpVersion, findKnown, osKey as toolsOsKey, versionAccepted, versionOf, withPath } from './lib/tools.mjs';

export const CORE = [
  {
    id: 'git', cmd: ['git', '--version'], why: 'сохранять работу и отправлять её на GitHub',
    install: { windows: ['winget install --id Git.Git -e --source winget --accept-source-agreements --accept-package-agreements'], mac: ['brew install git'], linux: ['sudo apt-get install -y git'] },
    paths: { windows: ['%ProgramFiles%\\Git\\cmd\\git.exe'], mac: ['/opt/homebrew/bin/git', '/usr/local/bin/git'], linux: ['/usr/bin/git'] },
  },
  {
    id: 'node', cmd: ['node', '--version'], min: '20', why: 'на нём работают все скрипты харнесса',
    install: { windows: ['winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-source-agreements --accept-package-agreements'], mac: ['brew install node'], linux: ['sudo apt-get install -y nodejs'] },
    verify: { linux: 'сверить: в дистрибутивах версия бывает старше 20' },
  },
  {
    id: 'gh', cmd: ['gh', '--version'], why: 'репозиторий, ветки и PR на GitHub',
    install: { windows: ['winget install --id GitHub.cli -e --source winget --accept-source-agreements --accept-package-agreements'], mac: ['brew install gh'], linux: ['sudo apt-get install -y gh'] },
    paths: { windows: ['%ProgramFiles%\\GitHub CLI\\gh.exe'], mac: ['/opt/homebrew/bin/gh', '/usr/local/bin/gh'], linux: ['/usr/bin/gh'] },
    verify: { linux: 'сверить: пакет gh есть не во всех дистрибутивах' },
  },
];

export const osKey = toolsOsKey;


function applies(req, manifest) {
  if (!req.when || req.when === 'always') return true;
  if (!manifest) return false;
  if (req.when === 'storage-postgres') return manifest.storage?.type === 'postgres';
  if (req.when === 'frontend') return Boolean(manifest.frontend?.kind) && manifest.frontend.kind !== 'none';
  return true;
}

/** {scripts} в команде установки → абсолютный путь scripts/ работающей копии (до шага 0.3 .harness/ ещё нет). */
export const withScripts = (cmd, scriptsDir = SCRIPTS_DIR) => String(cmd).replaceAll('{scripts}', String(scriptsDir).split('\\').join('/'));

const OWN_SCRIPT = /^node "\{scripts\}\/([^"]+)"((?:\s+[^\s"'`$%&|;<>()]+)*)\s*$/;

/**
 * Как запускать команду установки: { file, args, shell }. Свой скрипт харнесса (node "{scripts}/…" [флаги]) —
 * process.execPath с путём отдельным аргументом, без оболочки: кавычки, $ и % в пути к scripts/ не исполняются.
 * Прочие команды (winget, brew, apt) — строкой через оболочку; {scripts} в них при пути с метасимволами — отказ.
 */
export function installSpawn(raw, scriptsDir = SCRIPTS_DIR, execPath = process.execPath) {
  const m = OWN_SCRIPT.exec(String(raw));
  if (m) return { file: execPath, args: [join(scriptsDir, ...m[1].split('/')), ...m[2].trim().split(/\s+/).filter(Boolean)], shell: false };
  if (String(raw).includes('{scripts}') && /["$`%]/.test(String(scriptsDir))) {
    throw new Error(`путь к scripts/ содержит метасимвол оболочки ("$\`%): ${scriptsDir} — команду «${raw}» не запускаю`);
  }
  return { file: withScripts(raw, scriptsDir), args: [], shell: true };
}

/** Недостающее в порядке установки: требование после того, что в needs (uv → python, php → php-ext). */
export function orderByNeeds(list) {
  const byId = new Map(list.map((m) => [m.id, m]));
  const out = [];
  const seen = new Set();
  const visit = (m, depth = 0) => {
    if (seen.has(m.id) || depth > list.length) return;
    if (m.needs && byId.has(m.needs)) visit(byId.get(m.needs), depth + 1);
    seen.add(m.id);
    out.push(m);
  };
  for (const m of list) visit(m);
  return out;
}

/**
 * runDoctor({ manifest, adapters, platform, exec, exists, env, scriptsDir }) → { ok, missing, found, lines, auth }.
 * missing: [{ id, why, install: [команды для ОС], needs?, postInstall?, verify? }].
 * check: 'probe' — код 0 значит «есть», иначе первая строка вывода — причина. needs — требование ставится раньше:
 * пока его нет, зависимое не проверяется и числится недостающим «сначала <needs>».
 * auth.gh: true — вход в gh есть, false — нет (ok = false: вход делает человек, `gh auth login --web`), null — gh нет.
 */
export async function runDoctor({
  manifest = null, adapters = null, platform = process.platform, exec = realExec, exists = existsSync, env = process.env, scriptsDir = SCRIPTS_DIR,
} = {}) {
  const os = osKey(platform);
  let reqs = [...CORE];
  if (adapters) for (const ad of adapters) reqs.push(...(ad.doctor ?? []));
  else if (manifest?.backend?.language) {
    const { adaptersFor } = await import('./stacks/index.mjs');
    try {
      for (const ad of await adaptersFor(manifest)) reqs.push(...ad.doctor);
    } catch (e) {
      reqs.push({ id: 'stack', unsupported: e.message });
    }
  }
  reqs = reqs.filter((r) => applies(r, manifest));

  const missing = [];
  const found = [];
  const lines = [];
  const dirs = []; // папки инструментов, найденных по известным путям: в PATH следующих проверок
  const runEnv = () => (dirs.length ? { ...withPath(dirs, env) } : undefined);
  for (const req of reqs) {
    if (req.unsupported) {
      lines.push(`[!!] стек: ${req.unsupported}`);
      missing.push({ id: req.id, why: req.unsupported, install: [] });
      continue;
    }
    const install = (req.install?.[os] ?? []).map((c) => withScripts(c, scriptsDir));
    const spawn = (req.install?.[os] ?? []).map((c) => {
      try {
        return installSpawn(c, scriptsDir);
      } catch (e) {
        return { error: e.message };
      }
    });
    const note = req.verify?.[os] ? ` (${req.verify[os]})` : '';
    const lack = (why) => missing.push({ id: req.id, why, install, spawn, ...(req.needs ? { needs: req.needs } : {}), postInstall: req.postInstall, verify: req.verify?.[os] });
    if (req.needs && missing.some((m) => m.id === req.needs)) {
      lack(`сначала ${req.needs}`);
      lines.push(`[!!] ${req.id}: проверится после установки ${req.needs} — ${install.join(' && ')}${note}`);
      continue;
    }
    let atPath = findKnown(req, { os, env, exists });
    if (atPath && req.id === 'chrome') {
      found.push({ id: req.id, path: atPath });
      lines.push(`[ok] ${req.id}: ${atPath}`);
      continue;
    }
    const run = (file) => exec(file, req.cmd.slice(1), { timeoutMs: 30_000, ...(runEnv() ? { env: runEnv() } : {}) });
    let r = await run(atPath ?? req.cmd[0]);
    // в известной папке старая версия — пробуем PATH: годится — берём его, а папку в PATH не ставим
    if (atPath && req.min && req.check !== 'probe' && !isMissingTool(r) && r.code === 0) {
      const v = versionOf(`${r.stdout}\n${r.stderr}`);
      if (v && !versionAccepted(req, v, env)) {
        const viaPath = await run(req.cmd[0]);
        const v2 = !isMissingTool(viaPath) && viaPath.code === 0 ? versionOf(`${viaPath.stdout}\n${viaPath.stderr}`) : null;
        if (v2 && versionAccepted(req, v2, env)) {
          r = viaPath;
          atPath = null;
        }
      }
    }
    if (req.check === 'probe') {
      if (!isMissingTool(r) && r.code === 0) {
        found.push({ id: req.id, path: atPath });
        lines.push(`[ok] ${req.id}`);
      } else {
        const why = `${r.stderr ?? ''}\n${r.stdout ?? ''}`.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? `${req.cmd.join(' ')} — код ${r.code}`;
        lack(why);
        lines.push(`[!!] ${req.id}: ${why} — ${install.join(' && ')}${note}`);
      }
      continue;
    }
    if (isMissingTool(r) || r.code !== 0) {
      lack(req.why ?? 'нужен проекту');
      lines.push(`[!!] ${req.id}: не найден — ${install.join(' && ')}${note}`);
      continue;
    }
    const ver = versionOf(`${r.stdout}\n${r.stderr}`);
    if (req.min && ver && cmpVersion(ver, req.min) < 0) {
      const auto = req.toolchainAuto && cmpVersion(ver, req.toolchainAuto) >= 0 && (env.GOTOOLCHAIN ?? 'auto') !== 'local';
      if (auto) {
        found.push({ id: req.id, version: ver.join('.'), path: atPath });
        if (atPath && !dirs.includes(dirname(atPath))) dirs.push(dirname(atPath));
        lines.push(`[ok] ${req.id} ${ver.join('.')} — нужная версия ${req.min} скачается сама (GOTOOLCHAIN=auto)`);
        continue;
      }
      lack(`нужна версия ${req.min} или новее, стоит ${ver.join('.')}`);
      lines.push(`[!!] ${req.id} ${ver.join('.')}: нужна ${req.min}+ — ${install.join(' && ')}${note}`);
      continue;
    }
    found.push({ id: req.id, version: ver?.join('.') ?? '?', path: atPath });
    if (atPath && !dirs.includes(dirname(atPath))) dirs.push(dirname(atPath));
    lines.push(`[ok] ${req.id} ${ver?.join('.') ?? ''}`.trim());
  }
  const auth = { gh: null };
  const gh = found.find((f) => f.id === 'gh');
  if (gh) {
    const a = await exec(gh.path ?? 'gh', ['auth', 'status'], { timeoutMs: 30_000 });
    auth.gh = !isMissingTool(a) && a.code === 0;
    lines.push(auth.gh ? '[ok] gh: вход в GitHub выполнен' : '[!!] gh: вход в GitHub не выполнен — gh auth login --web (браузер, разовое действие человека)');
  }
  return { ok: missing.length === 0 && auth.gh !== false, missing, found, lines, auth };
}

/** Пробный запуск Chrome так же, как драйвер QA (playwright-core, channel chrome, без окна). launch — для тестов. */
export async function checkQaChrome(launch) {
  try {
    if (!launch) {
      const { chromium } = await import('playwright-core');
      launch = (o) => chromium.launch(o);
    }
    const browser = await launch({ channel: 'chrome', headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent('<main data-qa="screen_doctor">ok</main>');
      const text = await page.textContent('[data-qa="screen_doctor"]');
      return text === 'ok' ? { ok: true } : { ok: false, why: 'страница открылась, но метка data-qa не прочиталась' };
    } finally {
      await browser.close();
    }
  } catch (e) {
    const why = e?.code === 'ERR_MODULE_NOT_FOUND' ? 'не установлен playwright-core (зависимости скриптов)' : String(e?.message ?? e).split('\n')[0];
    return { ok: false, why };
  }
}

/** Итог fresh-env: код — по недостающему ПО и упавшим командам; вход в gh — отдельная подсказка, на код не влияет. */
export function freshEnvOutcome(after, failed) {
  const soft = after.missing.length === 0;
  const lines = [];
  if (soft) lines.push('\nГотово. Перезапусти Claude Code, чтобы новый PATH подхватился насовсем (шаг 0.2б).');
  if (after.auth?.gh === false) lines.push('Вход в GitHub (разово, делает человек): gh auth login --web');
  return { code: soft && !failed ? 0 : 1, lines };
}

/** Строки doctor для итога install.mjs: [метка, текст]. */
export function doctorSummary(res) {
  if (!res) return [['!!', 'doctor: не запустился — node scripts/doctor.mjs']];
  if (res.ok) return [['ok', 'doctor: всё на месте']];
  const rows = res.missing.map((m) => ['!!', `doctor: нет ${m.id} — ${m.install.join(' && ')}`]);
  if (res.auth?.gh === false) rows.push(['!!', 'войди в GitHub: gh auth login --web']);
  return rows;
}

/** Папки найденных по известным путям инструментов — в PATH текущего процесса. */
export function extendPath(found, env = process.env) {
  const dirs = [...new Set(found.filter((f) => f.path).map((f) => dirname(f.path)))];
  Object.assign(env, withPath(dirs, env));
}

if (isMain(import.meta.url) && process.argv.includes('--qa')) {
  const r = await checkQaChrome();
  if (r.ok) console.log('[ok] Chrome запускается через playwright-core, метки data-qa читаются — QA через экран может работать.');
  else {
    console.log(`[!!] Chrome для QA не запустился: ${r.why}`);
    console.log('  Установка Chrome — node .harness/scripts/doctor.mjs --install; зависимости — node .harness/scripts/sync-to-project.mjs --deps');
  }
  process.exit(r.ok ? 0 : 1);
}

if (isMain(import.meta.url)) {
  const root = findProjectRoot();
  const manifest = root ? await loadManifest(root).catch(() => null) : null;
  const res = await runDoctor({ manifest });
  extendPath(res.found);
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    process.exit(res.ok ? 0 : 1);
  }
  console.log(`Осмотр машины${manifest ? ` для проекта «${manifest.name ?? manifest.id}»` : ' (проекта ещё нет — минимум)'}:`);
  for (const l of res.lines) console.log(`  ${l}`);
  if (res.missing.length && process.argv.includes('--install')) {
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync(process.execPath, [join(SCRIPTS_DIR, 'setup', 'fresh-env.mjs'), ...res.missing.map((m) => m.id)], { stdio: 'inherit' });
    process.exit(r.status ?? 1);
  }
  if (!res.ok) {
    if (res.missing.length) console.log('\nЧего-то не хватает: выполни команды выше (или node .harness/scripts/doctor.mjs --install), потом открой терминал заново.');
    if (res.auth.gh === false) console.log('\nВход в GitHub: gh auth login --web — откроется браузер с кодом, человек нажимает «Продолжить» и «Authorize».');
    for (const m of res.missing.filter((x) => x.postInstall)) console.log(`  ${m.id}: ${m.postInstall}`);
  } else console.log('\nВсё на месте.');
  process.exit(res.ok ? 0 : 1);
}

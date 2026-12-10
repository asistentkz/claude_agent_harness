#!/usr/bin/env node
// Осмотр машины: обязательное окружение по манифесту и команда установки для текущей ОС (критерий 9).
//   node doctor.mjs [--install] [--json]
//   node doctor.mjs --qa        — пробный запуск Chrome через playwright-core, как его запускает драйвер QA
// Без project.yaml проверяется минимум: git, Node ≥ 20, gh и вход в него (gh auth status).
import { existsSync, readdirSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { isMain } from './lib/cli.mjs';
import { exec as realExec, isMissingTool } from './lib/exec.mjs';
import { findProjectRoot, loadManifest, SCRIPTS_DIR } from './lib/project.mjs';

export const CORE = [
  {
    id: 'git', cmd: ['git', '--version'], why: 'сохранять работу и отправлять её на GitHub',
    install: { windows: ['winget install --id Git.Git -e'], mac: ['brew install git'], linux: ['sudo apt-get install -y git'] },
    paths: { windows: ['%ProgramFiles%\\Git\\cmd\\git.exe'], mac: ['/opt/homebrew/bin/git', '/usr/local/bin/git'], linux: ['/usr/bin/git'] },
  },
  {
    id: 'node', cmd: ['node', '--version'], min: '20', why: 'на нём работают все скрипты харнесса',
    install: { windows: ['winget install --id OpenJS.NodeJS.LTS -e'], mac: ['brew install node'], linux: ['sudo apt-get install -y nodejs'] },
    verify: { linux: 'сверить: в дистрибутивах версия бывает старше 20' },
  },
  {
    id: 'gh', cmd: ['gh', '--version'], why: 'репозиторий, ветки и PR на GitHub',
    install: { windows: ['winget install --id GitHub.cli -e'], mac: ['brew install gh'], linux: ['sudo apt-get install -y gh'] },
    paths: { windows: ['%ProgramFiles%\\GitHub CLI\\gh.exe'], mac: ['/opt/homebrew/bin/gh', '/usr/local/bin/gh'], linux: ['/usr/bin/gh'] },
    verify: { linux: 'сверить: пакет gh есть не во всех дистрибутивах' },
  },
];

const KNOWN = {
  go: { windows: ['%ProgramFiles%\\Go\\bin\\go.exe'], mac: ['/opt/homebrew/bin/go', '/usr/local/go/bin/go'], linux: ['/usr/local/go/bin/go', '/usr/bin/go'] },
  psql: { mac: ['/opt/homebrew/bin/psql', '/usr/local/bin/psql'], linux: ['/usr/bin/psql'] },
};

export const osKey = (platform) => (platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : 'linux');

const expand = (p, env) => p.replace(/%([^%]+)%/g, (_, k) => env[k] ?? env[k.toUpperCase()] ?? `%${k}%`);

function versionOf(text) {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(text ?? ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

function cmpVersion(a, min) {
  const b = String(min).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** Известные папки PostgreSQL на Windows: Program Files\PostgreSQL\<версия>\bin\psql.exe. */
function pgWindowsPaths(env) {
  const base = join(env.ProgramFiles ?? 'C:\\Program Files', 'PostgreSQL');
  try {
    return readdirSync(base).sort((a, b) => Number(b) - Number(a)).map((v) => join(base, v, 'bin', 'psql.exe'));
  } catch {
    return [];
  }
}

function applies(req, manifest) {
  if (!req.when || req.when === 'always') return true;
  if (!manifest) return false;
  if (req.when === 'storage-postgres') return manifest.storage?.type === 'postgres';
  if (req.when === 'frontend') return Boolean(manifest.frontend?.kind) && manifest.frontend.kind !== 'none';
  return true;
}

/**
 * runDoctor({ manifest, platform, exec, exists, env }) → { ok, missing, found, lines, auth }.
 * missing: [{ id, why, install: [команды для ОС], postInstall?, verify? }].
 * auth.gh: true — вход в gh есть, false — нет (ok = false: вход делает человек, `gh auth login --web`), null — gh нет.
 */
export async function runDoctor({ manifest = null, platform = process.platform, exec = realExec, exists = existsSync, env = process.env } = {}) {
  const os = osKey(platform);
  let reqs = [...CORE];
  if (manifest?.backend?.language) {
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
  for (const req of reqs) {
    if (req.unsupported) {
      lines.push(`[!!] стек: ${req.unsupported}`);
      missing.push({ id: req.id, why: req.unsupported, install: [] });
      continue;
    }
    const known = [...(req.paths?.[os] ?? []), ...(KNOWN[req.id]?.[os] ?? []), ...(req.id === 'psql' && os === 'windows' ? pgWindowsPaths(env) : [])]
      .map((p) => expand(p, env));
    const atPath = known.find((p) => exists(p));
    let r = null;
    if (atPath && req.id === 'chrome') {
      found.push({ id: req.id, path: atPath });
      lines.push(`[ok] ${req.id}: ${atPath}`);
      continue;
    }
    r = await exec(atPath ?? req.cmd[0], req.cmd.slice(1), { timeoutMs: 30_000 });
    const install = req.install?.[os] ?? [];
    const note = req.verify?.[os] ? ` (${req.verify[os]})` : '';
    if (isMissingTool(r) || r.code !== 0) {
      missing.push({ id: req.id, why: req.why ?? 'нужен проекту', install, postInstall: req.postInstall, verify: req.verify?.[os] });
      lines.push(`[!!] ${req.id}: не найден — ${install.join(' && ')}${note}`);
      continue;
    }
    const ver = versionOf(`${r.stdout}\n${r.stderr}`);
    if (req.min && ver && cmpVersion(ver, req.min) < 0) {
      const auto = req.toolchainAuto && cmpVersion(ver, req.toolchainAuto) >= 0 && (env.GOTOOLCHAIN ?? 'auto') !== 'local';
      if (auto) {
        found.push({ id: req.id, version: ver.join('.'), path: atPath });
        lines.push(`[ok] ${req.id} ${ver.join('.')} — нужная версия ${req.min} скачается сама (GOTOOLCHAIN=auto)`);
        continue;
      }
      missing.push({ id: req.id, why: `нужна версия ${req.min} или новее, стоит ${ver.join('.')}`, install, postInstall: req.postInstall, verify: req.verify?.[os] });
      lines.push(`[!!] ${req.id} ${ver.join('.')}: нужна ${req.min}+ — ${install.join(' && ')}${note}`);
      continue;
    }
    found.push({ id: req.id, version: ver?.join('.') ?? '?', path: atPath });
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
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const dirs = found.filter((f) => f.path).map((f) => dirname(f.path));
  const cur = String(env[key] ?? '').split(delimiter);
  for (const d of dirs) if (!cur.includes(d)) cur.unshift(d);
  env[key] = cur.join(delimiter);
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

// Известные папки инструментов и PATH команд адаптеров: doctor находит рантайм по папке —
// шаги ah-check, run.mjs и QA зовут тот же exe, а не первый попавшийся в PATH (старый php в PATH).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

export const osKey = (platform = process.platform) => (platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : 'linux');

const WINGET = '%LOCALAPPDATA%\\Microsoft\\WinGet';
const WINGET_PF = '%ProgramFiles%\\WinGet';
const SRC = 'Microsoft.Winget.Source_8wekyb3d8bbwe';
const UNIX_UV = ['/opt/homebrew/bin/uv', '/usr/local/bin/uv', '~/.local/bin/uv'];

/** Папки, где инструмент лежит после установки командой из doctor, даже если PATH ещё старый. XAMPP не входит. */
export const KNOWN = {
  go: { windows: ['%ProgramFiles%\\Go\\bin\\go.exe'], mac: ['/opt/homebrew/bin/go', '/usr/local/go/bin/go'], linux: ['/usr/local/go/bin/go', '/usr/bin/go'] },
  psql: { mac: ['/opt/homebrew/bin/psql', '/usr/local/bin/psql'], linux: ['/usr/bin/psql'] },
  uv: {
    windows: [`${WINGET}\\Links\\uv.exe`, `${WINGET}\\Packages\\astral-sh.uv_${SRC}\\uv.exe`],
    mac: UNIX_UV,
    linux: UNIX_UV,
  },
  php: {
    windows: ['8.5', '8.4'].flatMap((v) => [`${WINGET}\\Packages\\PHP.PHP.${v}_${SRC}\\php.exe`, `${WINGET_PF}\\Packages\\PHP.PHP.${v}_${SRC}\\php.exe`]),
    mac: ['/opt/homebrew/opt/php@8.5/bin/php', '/usr/local/opt/php@8.5/bin/php'],
    linux: ['/usr/bin/php'],
  },
};

/** %VAR% и ~ в пути — по окружению. */
export function expand(p, env = process.env) {
  const home = env.HOME || env.USERPROFILE || homedir();
  return String(p)
    .replace(/%([^%]+)%/g, (_, k) => env[k] ?? env[k.toUpperCase()] ?? `%${k}%`)
    .replace(/^~(?=$|[\\/])/, home);
}

/** PostgreSQL на Windows: Program Files\PostgreSQL\<версия>\bin\psql.exe, старшая версия первой. */
export function pgWindowsPaths(env = process.env, list = readdirSync) {
  const base = join(env.ProgramFiles ?? 'C:\\Program Files', 'PostgreSQL');
  try {
    return list(base).sort((a, b) => Number(b) - Number(a)).map((v) => join(base, v, 'bin', 'psql.exe'));
  } catch {
    return [];
  }
}

/** Известные пути требования doctor для ОС: свои paths, затем общие KNOWN. */
export function knownPaths(req, { os = osKey(), env = process.env } = {}) {
  const id = req?.id;
  const list = [...(req?.paths?.[os] ?? []), ...(KNOWN[id]?.[os] ?? []), ...(id === 'psql' && os === 'windows' ? pgWindowsPaths(env) : [])];
  return [...new Set(list.map((p) => expand(p, env)))];
}

/**
 * Первый существующий известный путь или null.
 * AH_TOOLS_PATH_ONLY=1 — только PATH, без известных папок: так проверяется случай «инструмента нет».
 */
export function findKnown(req, { os = osKey(), env = process.env, exists = existsSync } = {}) {
  if (env.AH_TOOLS_PATH_ONLY === '1') return null;
  return knownPaths(req, { os, env }).find((p) => exists(p)) ?? null;
}

/** Первая версия вида 1.2[.3] в тексте: [1, 2, 3] или null. */
export function versionOf(text) {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(text ?? ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

export function cmpVersion(a, min) {
  const b = String(min).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** Версия годится требованию doctor: не ниже min или (toolchainAuto) Go сам скачает нужную при GOTOOLCHAIN не local. */
export function versionAccepted(req, ver, env = process.env) {
  if (!req?.min || cmpVersion(ver, req.min) >= 0) return true;
  return Boolean(req.toolchainAuto) && cmpVersion(ver, req.toolchainAuto) >= 0 && (env.GOTOOLCHAIN ?? 'auto') !== 'local';
}

const runVersion = (file, args) => {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  return { code: r.error ? null : r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
};

/**
 * Папки рантаймов адаптеров (требования doctor без when и не probe), найденные по известным путям и принятые doctor:
 * при min версия exe в папке не ниже (иначе doctor берёт PATH — и папка в PATH не ставится).
 * Их ставят в начало PATH команд адаптера: шаг зовёт тот же exe, что нашёл doctor. run(file, args) → { code, out } — для тестов.
 */
export function toolDirs(adapters, { platform = process.platform, env = process.env, exists = existsSync, run = runVersion } = {}) {
  const os = osKey(platform);
  const dirs = [];
  for (const ad of adapters ?? []) {
    for (const req of ad?.doctor ?? []) {
      if (req.when || req.check === 'probe') continue;
      const at = findKnown(req, { os, env, exists });
      if (!at || dirs.includes(dirname(at))) continue;
      if (req.min) {
        const r = run(at, req.cmd.slice(1));
        const ver = r.code === 0 ? versionOf(r.out) : null;
        if (ver && !versionAccepted(req, ver, env)) continue;
      }
      dirs.push(dirname(at));
    }
  }
  return dirs;
}

/** Имя переменной PATH в этом окружении (на Windows — Path). */
export const pathKey = (env = process.env) => Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';

/** { PATH: dirs + текущий PATH } под тем же именем, что в env; пустой dirs — пустой объект. */
export function withPath(dirs, env = process.env) {
  if (!dirs?.length) return {};
  const key = pathKey(env);
  const cur = String(env[key] ?? '').split(delimiter).filter(Boolean);
  // папки рантайма — первыми, даже если они уже есть дальше в PATH: иначе старый php раньше в PATH победит
  return { [key]: [...dirs, ...cur.filter((d) => !dirs.includes(d))].join(delimiter) };
}

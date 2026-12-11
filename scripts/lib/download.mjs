// Загрузка файла со сверкой sha256 и кешем пользователя: без curl | sh, без непроверенных байтов на диске.
//   await download(url, { sha256, dest, cacheDir })  → { path, cached }
// Хеш не совпал — исключение, файл назначения не создаётся и не портится.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const sha256Of = (buf) => createHash('sha256').update(buf).digest('hex');

export const sha256File = (file) => sha256Of(readFileSync(file));

const HEX64 = /^[0-9a-f]{64}$/i;

/**
 * Хеш из текста файла вида «<sha256>  <имя>» (sha256sum) или одной строки с хешем.
 * name задан — строка ищется по имени файла; не нашлось — null.
 */
export function parseSha256Sum(text, name = null) {
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const [hash, file] = raw.trim().split(/\s+\*?/);
    if (!hash || !HEX64.test(hash)) continue;
    if (!name || !file || file.replace(/^\*/, '').split('/').pop() === name) return hash.toLowerCase();
  }
  return null;
}

/** Каталог кеша загрузок харнесса у пользователя. */
export function cacheHome(env = process.env, platform = process.platform) {
  if (platform === 'win32') return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'agent-harness', 'cache');
  if (platform === 'darwin') return join(homedir(), 'Library', 'Caches', 'agent-harness');
  return join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'agent-harness');
}

function writeAtomicBuf(file, buf) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.part`;
  writeFileSync(tmp, buf);
  try {
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * download(url, { sha256, dest, cacheDir, fetchImpl, timeoutMs }) → { path, cached }.
 * В кеше файл лежит под именем <sha256>: повторная загрузка не нужна; испорченный кеш перекачивается.
 */
export async function download(url, { sha256, dest, cacheDir = null, fetchImpl = fetch, timeoutMs = 120_000 } = {}) {
  if (!HEX64.test(String(sha256 ?? ''))) throw new Error('download: нужен ожидаемый sha256 (64 шестнадцатеричных знака)');
  if (!dest) throw new Error('download: нужен путь назначения dest');
  const want = sha256.toLowerCase();
  const cached = cacheDir ? join(cacheDir, want) : null;
  if (cached && existsSync(cached)) {
    if (sha256File(cached) === want) {
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(cached, dest);
      return { path: dest, cached: true };
    }
    rmSync(cached, { force: true });
  }
  let res;
  try {
    res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new Error(`download: не удалось скачать ${url} — нет сети? (${e?.cause?.code ?? e?.message ?? e})`);
  }
  if (!res.ok) throw new Error(`download: ${url} ответил ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha256Of(buf);
  if (got !== want) throw new Error(`download: sha256 не совпал для ${url}: ждали ${want}, пришло ${got} — файл не сохранён`);
  if (cached) writeAtomicBuf(cached, buf);
  writeAtomicBuf(dest, buf);
  return { path: dest, cached: false };
}

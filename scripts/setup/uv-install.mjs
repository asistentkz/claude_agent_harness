#!/usr/bin/env node
// Linux: uv из архива выпуска на GitHub в ~/.local/bin — без curl | sh. Версия и sha256 архива для каждой
// архитектуры закреплены здесь (взяты из .sha256 выпуска); архив качается через lib/download.mjs и до сверки
// хеша на диск не попадает. Распаковка — в Node (gzip + tar), внешний tar не нужен.
//   node uv-install.mjs
// Windows и macOS ставят uv своим менеджером пакетов (winget, brew) — см. doctor.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { isMain } from '../lib/cli.mjs';
import { cacheHome, download } from '../lib/download.mjs';

export const UV_VERSION = '0.13.14';

/** sha256 архивов uv-<triple>.tar.gz выпуска UV_VERSION (файлы .sha256 выпуска на GitHub). */
export const UV_SHA256 = {
  'x86_64-unknown-linux-gnu': '7102a7a85acbd33cd847451ead0b1e955ce28029e17ddb6bcc2bbc35f8fa2595',
  'aarch64-unknown-linux-gnu': '491d65a789c851fd4c05d7bcd053086bcfd0c949f4bacf80dff267da2d2b16bc',
  'x86_64-unknown-linux-musl': '9d643b9d7195db774996f9d1eaf6a3ca9e0a48dded21572014cc0b24ef551c26',
  'aarch64-unknown-linux-musl': '1ab3f15aa9ab8bb856dc183edd2348e4e0f6ec26733d89e3ebd1de4f4611c66f',
};

const ARCH = { x64: 'x86_64', arm64: 'aarch64' };

/** glibc или musl по отчёту процесса Node (на musl нет glibcVersionRuntime). */
export const libcOf = (report) => (report?.header?.glibcVersionRuntime ? 'gnu' : 'musl');

/** Архив для архитектуры: { triple, name, url, sha256 } или null — сборки под эту архитектуру не закреплено. */
export function assetFor({ arch = process.arch, libc = 'gnu', version = UV_VERSION } = {}) {
  const cpu = ARCH[arch];
  if (!cpu) return null;
  const triple = `${cpu}-unknown-linux-${libc}`;
  const sha256 = UV_SHA256[triple];
  if (!sha256 || version !== UV_VERSION) return null;
  const name = `uv-${triple}.tar.gz`;
  return { triple, name, sha256, url: `https://github.com/astral-sh/uv/releases/download/${version}/${name}` };
}

/** Каталог установки: ~/.local/bin (XDG). */
export const targetDir = (env = process.env) => join(env.HOME || homedir(), '.local', 'bin');

/** Есть ли dir в PATH — иначе подсказка, как его добавить. */
export function inPath(dir, pathValue = process.env.PATH ?? '') {
  const norm = (p) => p.replace(/\/+$/, '');
  return pathValue.split(delimiter).filter(Boolean).some((p) => norm(p) === norm(dir));
}

/** Версия из вывода «uv 0.13.14 (…)»; нет — null. */
export const versionOf = (out) => /\buv (\d+\.\d+\.\d+)\b/.exec(String(out ?? ''))?.[1] ?? null;

const octal = (buf) => {
  const s = buf.toString('latin1').replace(/\0.*$/s, '').trim();
  return s ? Number.parseInt(s, 8) : 0;
};

/**
 * Файлы tar (ustar, с длинными именами GNU ././@LongLink): [{ name, mode, data }]; каталоги и ссылки пропускаются.
 * Путь с «..» или абсолютный — ошибка: архив не пишет мимо каталога назначения.
 */
export function untar(buf) {
  const out = [];
  let longName = null;
  for (let off = 0; off + 512 <= buf.length;) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const size = octal(header.subarray(124, 136));
    const type = String.fromCharCode(header[156] || 48);
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    let name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    if (prefix) name = `${prefix}/${name}`;
    if (longName) {
      name = longName;
      longName = null;
    }
    const data = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0.*$/s, '');
      continue;
    }
    if (type !== '0' && type !== '\0') continue;
    if (name.startsWith('/') || name.split('/').includes('..')) throw new Error(`uv-install: подозрительный путь в архиве: ${name}`);
    out.push({ name, mode: octal(header.subarray(100, 108)), data: Buffer.from(data) });
  }
  return out;
}

/** uv и uvx из распакованного архива (лежат в каталоге uv-<triple>/). */
export function pickBinaries(files) {
  const by = (exe) => files.find((f) => f.name.split('/').pop() === exe);
  const uv = by('uv');
  if (!uv) throw new Error('uv-install: в архиве нет файла uv');
  return { uv, uvx: by('uvx') ?? null };
}

function writeExecutable(file, data) {
  const tmp = `${file}.${process.pid}.part`;
  writeFileSync(tmp, data, { mode: 0o755 });
  chmodSync(tmp, 0o755);
  try {
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

async function main() {
  if (process.platform !== 'linux') {
    console.log('Этот установщик — для Linux. Windows: winget install --id astral-sh.uv -e; macOS: brew install uv');
    return 1;
  }
  const dir = targetDir();
  const bin = join(dir, 'uv');
  if (existsSync(bin)) {
    const have = versionOf(spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout);
    if (have === UV_VERSION) {
      console.log(`uv ${have} уже стоит: ${bin}`);
      return 0;
    }
  }
  const asset = assetFor({ libc: libcOf(process.report?.getReport?.()) });
  if (!asset) {
    console.error(`[!!] Для ${process.arch} нет закреплённой сборки uv ${UV_VERSION}. Поставь uv вручную: https://docs.astral.sh/uv/getting-started/installation/`);
    return 1;
  }
  console.log(`Скачиваю ${asset.name} (uv ${UV_VERSION}) со сверкой sha256…`);
  const archive = join(cacheHome(), 'uv', `${asset.sha256}.tar.gz`);
  try {
    await download(asset.url, { sha256: asset.sha256, dest: archive, cacheDir: join(cacheHome(), 'uv') });
  } catch (e) {
    console.error(`[!!] ${e.message ?? e}`);
    return 1;
  }
  const { uv, uvx } = pickBinaries(untar(gunzipSync(readFileSync(archive))));
  mkdirSync(dir, { recursive: true });
  writeExecutable(bin, uv.data);
  if (uvx) writeExecutable(join(dir, 'uvx'), uvx.data);
  const check = spawnSync(bin, ['--version'], { encoding: 'utf8' });
  if (check.status !== 0) {
    console.error(`[!!] ${bin} не запускается: ${(check.stderr || check.error?.message || '').trim()}`);
    return 1;
  }
  console.log(`Готово: ${check.stdout.trim()} в ${bin}`);
  if (!inPath(dir)) console.log(`Каталог ${dir} не в PATH: харнесс найдёт uv сам, а для терминала открой новое окно или добавь строку export PATH="$HOME/.local/bin:$PATH" в ~/.profile.`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main();

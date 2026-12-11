// setup/uv-install.mjs: выбор архива по архитектуре и libc, закреплённые хеши, распаковка tar в Node — без сети.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import { importRepo, run } from '../helpers.mjs';

const { UV_VERSION, UV_SHA256, assetFor, inPath, libcOf, pickBinaries, targetDir, untar, versionOf } = await importRepo('scripts/setup/uv-install.mjs');
const { parseSha256Sum } = await importRepo('scripts/lib/download.mjs');

/** Архив tar из { имя: текст } (ustar, как у выпусков uv). */
function tar(files, { longName = false } = {}) {
  const blocks = [];
  const header = (name, size, type = '0') => {
    const h = Buffer.alloc(512);
    h.write(name.slice(0, 100), 0, 'utf8');
    h.write('0000755\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write(type, 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    return h;
  };
  const pad = (buf) => Buffer.concat([buf, Buffer.alloc((512 - (buf.length % 512)) % 512)]);
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    if (longName) {
      const n = Buffer.from(`${name}\0`);
      blocks.push(header('././@LongLink', n.length, 'L'), pad(n));
    }
    blocks.push(header(longName ? 'x' : name, data.length), pad(data));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

test('assetFor: x64/arm64 × glibc/musl — закреплённое имя, URL выпуска и sha256', () => {
  const a = assetFor({ arch: 'x64', libc: 'gnu' });
  assert.equal(a.name, 'uv-x86_64-unknown-linux-gnu.tar.gz');
  assert.equal(a.url, `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-x86_64-unknown-linux-gnu.tar.gz`);
  assert.match(a.sha256, /^[0-9a-f]{64}$/);
  assert.equal(assetFor({ arch: 'arm64', libc: 'musl' }).triple, 'aarch64-unknown-linux-musl');
  assert.equal(assetFor({ arch: 'ia32' }), null, 'нет закреплённой сборки — null, а не догадка');
  assert.equal(assetFor({ arch: 'x64', version: '0.0.1' }), null, 'хеши закреплены за одной версией');
});

test('хеши закреплены для четырёх архивов, все разные', () => {
  const hashes = Object.values(UV_SHA256);
  assert.equal(hashes.length, 4);
  assert.equal(new Set(hashes).size, 4);
  for (const h of hashes) assert.match(h, /^[0-9a-f]{64}$/);
});

test('строка .sha256 выпуска разбирается тем же parseSha256Sum, что и хеш в скрипте', () => {
  const line = `${UV_SHA256['x86_64-unknown-linux-gnu']}  uv-x86_64-unknown-linux-gnu.tar.gz\n`;
  assert.equal(parseSha256Sum(line, 'uv-x86_64-unknown-linux-gnu.tar.gz'), UV_SHA256['x86_64-unknown-linux-gnu']);
});

test('libcOf: glibc — по glibcVersionRuntime отчёта Node, иначе musl', () => {
  assert.equal(libcOf({ header: { glibcVersionRuntime: '2.39' } }), 'gnu');
  assert.equal(libcOf({ header: {} }), 'musl');
  assert.equal(libcOf(undefined), 'musl');
});

test('untar: файлы из каталога архива; длинные имена GNU; uv и uvx находятся по имени', () => {
  const files = untar(gunzipSync(gzipSync(tar({ 'uv-x86_64-unknown-linux-gnu/uv': 'UV', 'uv-x86_64-unknown-linux-gnu/uvx': 'UVX' }))));
  assert.deepEqual(files.map((f) => f.name), ['uv-x86_64-unknown-linux-gnu/uv', 'uv-x86_64-unknown-linux-gnu/uvx']);
  const { uv, uvx } = pickBinaries(files);
  assert.equal(uv.data.toString(), 'UV');
  assert.equal(uvx.data.toString(), 'UVX');
  assert.equal(uv.mode, 0o755);
  const long = `${'d'.repeat(120)}/uv`;
  assert.equal(untar(tar({ [long]: 'x' }, { longName: true }))[0].name, long);
});

test('untar: путь с .. или абсолютный — ошибка; без uv — ошибка', () => {
  assert.throws(() => untar(tar({ '../evil': 'x' })), /подозрительный путь/);
  assert.throws(() => untar(tar({ '/etc/passwd': 'x' })), /подозрительный путь/);
  assert.throws(() => pickBinaries(untar(tar({ 'dir/README': 'x' }))), /нет файла uv/);
});

test('targetDir — ~/.local/bin; inPath видит каталог с хвостовым слешем', () => {
  assert.match(targetDir({ HOME: '/srv/demo' }).split('\\').join('/'), /\/srv\/demo\/\.local\/bin$/);
  const sep = process.platform === 'win32' ? ';' : ':';
  assert.equal(inPath('/srv/demo/.local/bin', ['/usr/bin', '/srv/demo/.local/bin/'].join(sep)), true);
  assert.equal(inPath('/srv/demo/.local/bin', '/usr/bin'), false);
});

test('versionOf: «uv 0.13.14 (…)» → 0.13.14', () => {
  assert.equal(versionOf('uv 0.13.14 (4cfccfead 2026-12-10 x86_64-unknown-linux-gnu)'), '0.13.14');
  assert.equal(versionOf('нет такой команды'), null);
});

test('вне Linux скрипт не ставит ничего и называет менеджер пакетов', { skip: process.platform === 'linux' }, () => {
  const r = run('scripts/setup/uv-install.mjs');
  assert.equal(r.code, 1);
  assert.match(r.out, /winget install --id astral-sh\.uv -e|brew install uv/);
});

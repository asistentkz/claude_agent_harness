// scripts/lib/download.mjs: загрузка со сверкой sha256 и кешем — на локальном HTTP-сервере, без сети.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { importRepo, tmpDir } from '../helpers.mjs';

const { download, parseSha256Sum, sha256Of } = await importRepo('scripts/lib/download.mjs');

const BODY = Buffer.from('архив инструмента\n');
const HASH = createHash('sha256').update(BODY).digest('hex');

/** Сервер: /file — тело, /moved — редирект на /file, /broken — 500. Считает запросы. */
async function server(t) {
  const hits = { n: 0 };
  const srv = http.createServer((req, res) => {
    hits.n += 1;
    if (req.url === '/file') res.end(BODY);
    else if (req.url === '/moved') res.writeHead(302, { Location: '/file' }).end();
    else res.writeHead(500).end('сломано');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  return { base: `http://127.0.0.1:${srv.address().port}`, hits };
}

test('sha256 совпал — файл записан; редирект проходит', async (t) => {
  const { base } = await server(t);
  const dir = tmpDir(t);
  const dest = path.join(dir, 'tool.bin');
  const r = await download(`${base}/moved`, { sha256: HASH, dest });
  assert.equal(r.cached, false);
  assert.deepEqual(fs.readFileSync(dest), BODY);
});

test('sha256 не совпал — исключение, файла назначения нет', async (t) => {
  const { base } = await server(t);
  const dir = tmpDir(t);
  const dest = path.join(dir, 'tool.bin');
  await assert.rejects(download(`${base}/file`, { sha256: '0'.repeat(64), dest }), /sha256 не совпал/);
  assert.equal(fs.existsSync(dest), false);
  assert.deepEqual(fs.readdirSync(dir), [], 'обрывков .part не остаётся');
});

test('кеш: второй раз без сети; испорченный кеш перекачивается', async (t) => {
  const { base, hits } = await server(t);
  const dir = tmpDir(t);
  const cacheDir = path.join(dir, 'cache');
  await download(`${base}/file`, { sha256: HASH, dest: path.join(dir, 'a.bin'), cacheDir });
  assert.equal(hits.n, 1);
  const again = await download(`${base}/file`, { sha256: HASH, dest: path.join(dir, 'b.bin'), cacheDir });
  assert.equal(again.cached, true);
  assert.equal(hits.n, 1, 'из кеша — без запроса');
  fs.writeFileSync(path.join(cacheDir, HASH), 'подмена');
  const fixed = await download(`${base}/file`, { sha256: HASH, dest: path.join(dir, 'c.bin'), cacheDir });
  assert.equal(fixed.cached, false);
  assert.equal(hits.n, 2);
  assert.equal(sha256Of(fs.readFileSync(path.join(cacheDir, HASH))), HASH);
});

test('ответ 500 и нет sha256 — понятные ошибки', async (t) => {
  const { base } = await server(t);
  const dest = path.join(tmpDir(t), 'x');
  await assert.rejects(download(`${base}/broken`, { sha256: HASH, dest }), /500/);
  await assert.rejects(download(`${base}/file`, { dest }), /sha256/);
});

test('нет сети — сообщение «нет сети?», а не трасса', async (t) => {
  const dest = path.join(tmpDir(t), 'x');
  const offline = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); };
  await assert.rejects(download('https://example.org/x', { sha256: HASH, dest, fetchImpl: offline }), /нет сети\?.*ENOTFOUND/);
});

test('parseSha256Sum: «хеш  имя», «хеш *имя», одна строка с хешем', () => {
  const h = 'a'.repeat(64);
  const other = 'b'.repeat(64);
  assert.equal(parseSha256Sum(`${h}  composer.phar\n`), h);
  assert.equal(parseSha256Sum(`${other}  a.tar.gz\n${h} *uv-x86_64.tar.gz\n`, 'uv-x86_64.tar.gz'), h);
  assert.equal(parseSha256Sum(`${h.toUpperCase()}\n`), h);
  assert.equal(parseSha256Sum('не хеш\n'), null);
  assert.equal(parseSha256Sum(`${h}  a.tar.gz\n`, 'b.tar.gz'), null);
});

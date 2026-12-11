// scripts/lib/tools.mjs: известные папки рантаймов и PATH команд адаптера (дефект 0.1.0: doctor находил
// инструмент по папке, а шаги звали первый попавшийся в PATH).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { importRepo } from '../helpers.mjs';

const { expand, knownPaths, findKnown, toolDirs, withPath, pathKey } = await importRepo('scripts/lib/tools.mjs');

test('expand: %VAR% и ~ по окружению', () => {
  assert.equal(expand('%LOCALAPPDATA%\\x\\uv.exe', { LOCALAPPDATA: 'D:\\Profiles\\Local' }), 'D:\\Profiles\\Local\\x\\uv.exe');
  assert.equal(expand('~/.local/bin/uv', { HOME: '/srv/uvhome' }), '/srv/uvhome/.local/bin/uv');
  assert.equal(expand('%NOPE%\\a', {}), '%NOPE%\\a');
});

test('knownPaths: свои paths требования раньше общих KNOWN', () => {
  const list = knownPaths({ id: 'go', paths: { linux: ['/opt/go/bin/go'] } }, { os: 'linux', env: {} });
  assert.equal(list[0], '/opt/go/bin/go');
  assert.ok(list.includes('/usr/local/go/bin/go'));
});

const STACK = { doctor: [
  { id: 'php', cmd: ['php', '--version'] },
  { id: 'php-ext', cmd: ['node', 'x'], check: 'probe', needs: 'php' },
  { id: 'psql', cmd: ['psql', '--version'], when: 'storage-postgres' },
] };

test('toolDirs: папки рантаймов без when и не probe; psql (when) и пробы не входят', () => {
  const at = '/opt/homebrew/opt/php@8.5/bin/php';
  const dirs = toolDirs([STACK], { platform: 'darwin', env: { HOME: '/Users/u' }, exists: (p) => p === at || p === '/opt/homebrew/bin/psql' });
  assert.deepEqual(dirs, [path.dirname(at)]);
});

test('AH_TOOLS_PATH_ONLY=1 — известные папки не смотрятся (проверка «нет инструмента»)', () => {
  const env = { AH_TOOLS_PATH_ONLY: '1' };
  assert.equal(findKnown({ id: 'php' }, { os: 'linux', env, exists: () => true }), null);
  assert.deepEqual(toolDirs([STACK], { platform: 'linux', env, exists: () => true }), []);
});

test('withPath: папки в начало PATH под тем же именем переменной; пусто — пустой объект', () => {
  const env = { Path: ['/a', '/b'].join(path.delimiter) };
  assert.equal(pathKey(env), 'Path');
  assert.deepEqual(withPath(['/x', '/a'], env), { Path: ['/x', '/a', '/b'].join(path.delimiter) });
  assert.deepEqual(withPath([], env), {});
  const late = { PATH: ['/old-php', '/new-php'].join(path.delimiter) };
  assert.deepEqual(withPath(['/new-php'], late), { PATH: ['/new-php', '/old-php'].join(path.delimiter) }, 'найденный doctor рантайм — раньше старого в PATH');
});

test('toolDirs: папка с версией ниже min не ставится в PATH (doctor её не принял и взял PATH); годная — ставится', () => {
  const at = '/opt/homebrew/bin/uv';
  const stack = { doctor: [{ id: 'uv', cmd: ['uv', '--version'], min: '0.13' }] };
  const opts = (out) => ({ platform: 'darwin', env: { HOME: '/Users/u' }, exists: (p) => p === at, run: () => ({ code: 0, out }) });
  assert.deepEqual(toolDirs([stack], opts('uv 0.9.1')), []);
  assert.deepEqual(toolDirs([stack], opts('uv 0.13.14')), [path.dirname(at)]);
});

test('toolDirs: toolchainAuto — старый go в папке годится, если GOTOOLCHAIN не local', () => {
  const at = '/usr/local/go/bin/go';
  const stack = { doctor: [{ id: 'go', cmd: ['go', 'version'], min: '1.26', toolchainAuto: '1.21' }] };
  const run = () => ({ code: 0, out: 'go version go1.24.1 linux/amd64' });
  assert.deepEqual(toolDirs([stack], { platform: 'linux', env: {}, exists: (p) => p === at, run }), [path.dirname(at)]);
  assert.deepEqual(toolDirs([stack], { platform: 'linux', env: { GOTOOLCHAIN: 'local' }, exists: (p) => p === at, run }), []);
});

// Критерий 10: validate-manifest на 13 фикстурах (manifest.md §5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importRepo, loadYaml, parseJsonOut, run } from '../helpers.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const pairs = fs
  .readdirSync(FIXTURES)
  .filter((f) => f.endsWith('.yaml'))
  .map((f) => f.replace(/\.yaml$/, ''))
  .sort();

const codes = (list) => (list ?? []).map((e) => (typeof e === 'string' ? e : e.code));

test('фикстур манифеста 13: 8 валидных (в том числе python и php) и 5 невалидных, у каждой есть .expect.json', () => {
  assert.equal(pairs.length, 13);
  assert.equal(pairs.filter((p) => p.startsWith('valid-')).length, 8);
  assert.equal(pairs.filter((p) => p.startsWith('invalid-')).length, 5);
  assert.ok(pairs.includes('valid-python-api-postgres') && pairs.includes('valid-php-templates-accounts'));
  assert.ok(!pairs.includes('invalid-python-out-of-scope'), 'python в поставке — фикстура отказа удалена');
  for (const p of pairs) assert.ok(fs.existsSync(path.join(FIXTURES, `${p}.expect.json`)), `нет ${p}.expect.json`);
});

function checkVerdict(name, result, expect) {
  assert.equal(result.ok, expect.ok, `${name}: ok`);
  const errs = codes(result.errors);
  const warns = codes(result.warnings);
  for (const e of expect.errors) assert.ok(errs.includes(e), `${name}: ждали ${e}, получили [${errs}]`);
  if (expect.ok) {
    assert.deepEqual(errs, [], `${name}: ошибок быть не должно`);
    assert.deepEqual([...warns].sort(), [...expect.warnings].sort(), `${name}: предупреждения`);
  }
  for (const [code, text] of Object.entries(expect.messages ?? {})) {
    const item = result.errors.find((e) => e.code === code);
    assert.ok(item, `${name}: нет ошибки ${code}`);
    assert.ok(String(item.message).includes(text), `${name}: сообщение ${code} должно называть версию ${text}: «${item.message}»`);
  }
}

for (const name of pairs) {
  test(`validate-manifest --json: ${name}`, () => {
    const expect = JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.expect.json`), 'utf8'));
    const r = run('scripts/validate-manifest.mjs', [path.join(FIXTURES, `${name}.yaml`), '--json']);
    const result = parseJsonOut(r, 'validate-manifest');
    assert.equal(r.code, expect.ok ? 0 : 1, `${name}: код выхода`);
    checkVerdict(name, result, expect);
  });

  test(`validateManifest(объект): ${name}`, async () => {
    const { validateManifest } = await importRepo('scripts/lib/manifest.mjs');
    const YAML = loadYaml();
    const expect = JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.expect.json`), 'utf8'));
    const obj = YAML.parse(fs.readFileSync(path.join(FIXTURES, `${name}.yaml`), 'utf8'));
    checkVerdict(name, validateManifest(obj), expect);
  });
}

test('validate-manifest без --json печатает код ошибки и выходит с 1', () => {
  const r = run('scripts/validate-manifest.mjs', [path.join(FIXTURES, 'invalid-accounts-no-postgres.yaml')]);
  assert.equal(r.code, 1);
  assert.match(r.out, /E3/);
  assert.match(r.out, /storage\.type/);
});

test('--strict делает предупреждение красным', () => {
  const r = run('scripts/validate-manifest.mjs', [path.join(FIXTURES, 'valid-bot-minimal.yaml'), '--strict']);
  assert.equal(r.code, 1);
  assert.match(r.out, /W2/);
});

test('без --strict предупреждение не валит: код 0 и метка [warn]', () => {
  const r = run('scripts/validate-manifest.mjs', [path.join(FIXTURES, 'valid-bot-minimal.yaml')]);
  assert.equal(r.code, 0);
  assert.match(r.out, /\[warn\]/);
  assert.match(r.out, /W2/);
});

test('--phase 6.2 включает W4 для undecided', () => {
  const r = run('scripts/validate-manifest.mjs', [path.join(FIXTURES, 'valid-hosting-undecided.yaml'), '--json', '--phase', '6.2']);
  const result = parseJsonOut(r, 'validate-manifest');
  assert.ok(codes(result.warnings).includes('W4'), `ждали W4: ${JSON.stringify(result.warnings)}`);
});

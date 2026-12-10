// schema/artifacts.json: пути и нумерация документов проекта (artifacts.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../helpers.mjs';

const EXPECTED = {
  manifest: 'project.yaml',
  status: '00-status.md',
  run_log: 'docs/run-log.md',
  env: '.env',
  security_exceptions: 'security-exceptions.yaml',
  kontekst: 'docs/05-kontekst.md',
  biznes_tz: 'docs/10-biznes-tz.md',
  paket_priyomki: 'design/paket-priyomki.html',
  profil: 'design/profil.md',
  katalog_ds: 'design/katalog.md',
  dizayn_tz: 'docs/20-dizayn-tz.md',
  revyu_pokrytiya: 'docs/25-revyu-pokrytiya.md',
  maket: 'design/maket.html',
  maket_itog: 'design/maket-itog.html',
  log_novogo: 'docs/90-log-novogo.md',
  tz_obshchee: 'docs/30-tz-obshchee.md',
  tz_back: 'docs/31-tz-back.md',
  tz_front: 'docs/32-tz-front.md',
  sverka: 'docs/33-sverka.md',
  security_report: 'docs/55-security.md',
  qa_report: 'docs/50-qa-report.md',
  qa_map: 'docs/52-karta-produkta.md',
  qa_tochnost: 'docs/51-qa-tochnost.md',
  qa_memory: 'qa/pamyat.md',
  qa_stop: 'qa/karta-stop.json',
  qa_trap: 'qa/_lovushka.json',
  qa_user: 'secrets/qa-user.json',
  spec: 'docs/SPEC.md',
  api: 'docs/API.md',
  schema_doc: 'docs/SCHEMA.md',
  runbook: 'docs/RUNBOOK.md',
  privacy: 'docs/PRIVACY.md',
  changelog: 'CHANGELOG.md',
  delivery: 'docs/60-postavka.md',
  itogi: 'docs/60-itogi.md',
  server_doc: 'docs/70-server.md',
};

function load() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'schema', 'artifacts.json'), 'utf8'));
}

test('artifacts.json: ключи и пути как в artifacts.md', () => {
  const a = load();
  for (const [key, p] of Object.entries(EXPECTED)) {
    assert.ok(a[key], `нет ключа ${key}`);
    assert.equal(a[key].path, p, `${key}.path`);
  }
});

test('artifacts.json: у каждой записи writer, kind, required_when; пути с /', () => {
  for (const [key, v] of Object.entries(load())) {
    assert.ok(v.writer, `${key}: нет writer`);
    assert.ok(['file', 'dir', 'glob'].includes(v.kind), `${key}: kind`);
    assert.ok(v.required_when, `${key}: нет required_when`);
    if (v.path) assert.ok(!v.path.includes('\\'), `${key}: путь с обратной чертой`);
  }
});

test('artifacts.json: шаблон, если указан, существует в репо', () => {
  for (const [key, v] of Object.entries(load())) {
    if (v.template) assert.ok(fs.existsSync(path.join(ROOT, ...v.template.split('/'))), `${key}: нет ${v.template}`);
  }
});

test('artifacts.json: нет сегментов из четырёх запрещённых имён папок', () => {
  const banned = [['con', 'tracts'], ['stan', 'dards'], ['integ', 'ration'], ['acc', 'ess']].map((p) => p.join(''));
  for (const [key, v] of Object.entries(load())) {
    const segs = String(v.path ?? '').split('/');
    assert.ok(!segs.some((s) => banned.includes(s)), `${key}: запрещённая папка в ${v.path}`);
  }
});

test('нумерация docs/: только префиксы 05, 10, 20, 25, 30–33, 50–55, 60, 70, 90', () => {
  const allowed = /^docs\/(05|10|20|25|3[0-3]|5[0-5]|60|70|90)-/;
  for (const [key, v] of Object.entries(load())) {
    const p = String(v.path ?? '');
    if (/^docs\/\d/.test(p)) assert.match(p, allowed, `${key}: ${p}`);
  }
});

test('artifacts.json: каждый writer — скилл skills/ah-*, агент agents/ah-*, скрипт scripts/*.mjs или human (агент по слову человека)', () => {
  const exists = (w) => w === 'human'
    || fs.existsSync(path.join(ROOT, 'skills', w, 'SKILL.md'))
    || fs.existsSync(path.join(ROOT, 'agents', `${w}.md`))
    || fs.existsSync(path.join(ROOT, 'scripts', ...`${w}.mjs`.split('/')));
  for (const [key, v] of Object.entries(load())) assert.ok(exists(v.writer), `${key}: писателя «${v.writer}» нет`);
});

test('artifacts.json: у каждого шаблона templates/docs и templates/design есть ключ с полем template', () => {
  const used = new Set(Object.values(load()).map((v) => v.template).filter(Boolean));
  for (const dir of ['docs', 'design']) {
    for (const n of fs.readdirSync(path.join(ROOT, 'templates', dir))) {
      assert.ok(used.has(`templates/${dir}/${n}`), `templates/${dir}/${n}: ни один ключ не ссылается`);
    }
  }
});

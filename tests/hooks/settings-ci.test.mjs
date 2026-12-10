// Шаблон настроек и CI: Grep под ah-guard, запрет чтения .env*, разрешения QA (M5, A1);
// действия закреплены по SHA и без сохранённого токена, gitleaks в CI проекта (L7, M6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { ROOT, importRepo, readText } from '../helpers.mjs';

const tpl = JSON.parse(readText(path.join(ROOT, 'hooks', 'settings.template.json')));

test('PreToolUse ah-guard видит Grep; в installer.md §3 тот же matcher', () => {
  const group = tpl.hooks.PreToolUse.find((g) => g.hooks.some((h) => h.command.includes('ah-guard.mjs')));
  assert.ok(group.matcher.split('|').includes('Grep'));
  assert.ok(readText(path.join(ROOT, 'docs', 'arch', 'installer.md')).includes(`\`${group.matcher.replaceAll('|', '\\|')}\``));
});

test('Stop ah-stop-check с timeout 90; в installer.md §3 то же', () => {
  const hook = tpl.hooks.Stop.flatMap((g) => g.hooks).find((h) => h.command.includes('ah-stop-check.mjs'));
  assert.equal(hook.timeout, 90);
  assert.match(readText(path.join(ROOT, 'docs', 'arch', 'installer.md')), /`ah-stop-check\.mjs` \(timeout 90\)/);
});

test('deny закрывает .env и любые .env.*', () => {
  assert.ok(tpl.permissions.deny.includes('Read(**/.env)'));
  assert.ok(tpl.permissions.deny.includes('Read(**/.env.*)'));
});

test('allow: start-local и только svodka у qa-tochnost', () => {
  const allow = tpl.permissions.allow;
  assert.ok(allow.includes('Bash(node .harness/scripts/qa/start-local.mjs:*)'));
  assert.ok(allow.includes('Bash(node .harness/scripts/qa-tochnost.mjs svodka:*)'));
  assert.ok(!allow.some((a) => /qa-tochnost\.mjs(:|\s+otmetit)/.test(a)), 'otmetit и общий доступ к qa-tochnost не разрешаются');
});

const SHA_PIN = /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/;

function usesOf(file) {
  return [...readText(file).matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
}

for (const rel of ['.github/workflows/harness-ci.yml', 'templates/project/ci/ah-check.yml.tmpl']) {
  test(`${rel}: actions закреплены по SHA, checkout без persist-credentials`, () => {
    const file = path.join(ROOT, ...rel.split('/'));
    const uses = usesOf(file);
    assert.ok(uses.length > 0);
    for (const u of uses) assert.match(u, SHA_PIN, `не закреплено по SHA: ${u}`);
    const text = readText(file);
    const checkouts = text.split('actions/checkout@').length - 1;
    const persist = text.split('persist-credentials: false').length - 1;
    assert.equal(persist, checkouts, 'у каждого checkout persist-credentials: false');
  });
}

test('адаптер go: setup-go закреплён по SHA', async () => {
  const go = (await importRepo('scripts/stacks/go.mjs')).default;
  for (const s of go.ci.setup) assert.match(s.uses, SHA_PIN);
});

test('CI проекта ставит gitleaks фиксированной версии со сверкой sha256 и запускает его', () => {
  const text = readText(path.join(ROOT, 'templates', 'project', 'ci', 'ah-check.yml.tmpl'));
  assert.match(text, /GITLEAKS_VERSION: \d+\.\d+\.\d+/);
  assert.match(text, /GITLEAKS_SHA256: [0-9a-f]{64}/);
  assert.match(text, /sha256sum -c/);
  assert.match(text, /gitleaks" git /);
});

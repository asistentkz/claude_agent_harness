// ah-post-edit-ui-lint: ui-lint из установленного харнесса по указателю ~/.claude/agent-harness.json,
// а не из .harness/ проекта; нет указателя — тишина и код 0 (L9).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { PROJECT_YAML_GO_NONE, run, tmpDir, writeFiles } from '../helpers.mjs';

const LINT = (mark) => `console.log('${mark}'); process.exit(1);\n`;

function setup(t, { pointer, file = 'web/a.html' }) {
  const home = tmpDir(t, 'ah-home-');
  const kit = tmpDir(t, 'ah-kit-');
  const project = tmpDir(t, 'ah-proj-');
  writeFiles(kit, { 'scripts/ui-lint.mjs': LINT('INSTALLED-LINT') });
  writeFiles(project, { 'project.yaml': PROJECT_YAML_GO_NONE, '.harness/scripts/ui-lint.mjs': LINT('PROJECT-LINT'), [file]: '<p>x</p>\n' });
  if (pointer) writeFiles(home, { '.claude/agent-harness.json': JSON.stringify({ home: kit, version: '0.1.0' }) });
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.AGENT_HARNESS_HOME;
  const payload = { cwd: project, tool_name: 'Edit', tool_input: { file_path: path.join(project, ...file.split('/')) } };
  return run('hooks/ah-post-edit-ui-lint.mjs', [], { cwd: project, env, input: JSON.stringify(payload) });
}

test('ui-lint запускается из установленного харнесса, копия в .harness/ не исполняется', (t) => {
  const r = setup(t, { pointer: true });
  assert.equal(r.code, 0, r.out);
  assert.match(r.stdout, /INSTALLED-LINT/);
  assert.doesNotMatch(r.stdout, /PROJECT-LINT/);
});

test('без указателя — код 0 и пустой вывод, даже если в .harness/ есть ui-lint', (t) => {
  const r = setup(t, { pointer: false });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.stdout.trim(), '');
});

test('шаблон Blade (.blade.php) проверяется, обычный .php — нет', (t) => {
  assert.match(setup(t, { pointer: true, file: 'resources/views/pages/a.blade.php' }).stdout, /INSTALLED-LINT/);
  assert.equal(setup(t, { pointer: true, file: 'app/Http/Controllers/Home.php' }).stdout.trim(), '');
});

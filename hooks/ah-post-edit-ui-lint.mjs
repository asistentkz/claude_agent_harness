#!/usr/bin/env node
// PostToolUse: после правки файла разметки — ui-lint по этому файлу. Не блокирует: замечания уходят агенту
// дополнительным контекстом, пока правка свежая. Вне проекта — код 0 и тишина.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

function findRoot(start) {
  let dir = resolve(start);
  for (;;) {
    const f = join(dir, 'project.yaml');
    if (existsSync(f)) {
      try {
        if (readFileSync(f, 'utf8').replace(/^﻿/, '').split(/\r?\n/).some((l) => /^harness:\s*["']?agent-harness["']?\s*(#.*)?$/.test(l.trimEnd()))) return dir;
      } catch { /* не наш */ }
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;

let payload;
try {
  payload = JSON.parse(input.replace(/^﻿/, '') || '{}');
} catch {
  process.exit(0);
}

const raw = String(payload.tool_input?.file_path ?? '');
// .blade.php — шаблоны Laravel; прочий .php — код, ui-lint его не смотрит
if (!raw || !/\.(html|css|tsx|jsx|vue|svelte|blade\.php)$/.test(raw)) process.exit(0);
const file = isAbsolute(raw) ? raw : resolve(payload.cwd || process.cwd(), raw);
const root = findRoot(dirname(file));
if (!root) process.exit(0);

// ui-lint берётся из установленного харнесса по указателю, не из .harness/ проекта: копию в проекте
// агент может подменить, и хук запустил бы её код. Указателя нет — тихо выходим.
function harnessScripts() {
  try {
    const ptr = JSON.parse(readFileSync(join(homedir(), '.claude', 'agent-harness.json'), 'utf8'));
    if (typeof ptr.home === 'string' && existsSync(join(ptr.home, 'scripts', 'ui-lint.mjs'))) return join(ptr.home, 'scripts');
  } catch { /* указателя нет */ }
  return null;
}

const scripts = harnessScripts();
if (!scripts) process.exit(0);
const r = spawnSync(process.execPath, [join(scripts, 'ui-lint.mjs'), '--file', file], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, timeout: 30_000 });
if (r.status === 0) process.exit(0);

const context = [
  `ui-lint по файлу ${file} нашёл замечания:`,
  `${r.stdout ?? ''}${r.stderr ?? ''}`.trim(),
  'Поправь сейчас, пока правка свежая. ah-check заблокирует то же самое.',
].join('\n');
process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: context } }));
process.exit(0);

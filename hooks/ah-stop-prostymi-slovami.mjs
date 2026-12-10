#!/usr/bin/env node
// Stop: страховка стиля ah-prostymi-slovami. Длинный ответ без блока «Простыми словами» или с нечитаемым блоком —
// один раз просим дописать (код 2). Стиль выключен человеком — молчим. Вне проекта — код 0 и тишина.
// Канарейка: ключа outputStyle нет нигде — стиль считается включённым (обновление Claude Code умеет выбить ключ).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const METKA = 'Простыми словами';
const STYLE = 'ah-prostymi-slovami';
const MIN_CHARS = 750;
const MIN_LINES = 10;
const MAX_WORDS = 70;
const MAX_SENTENCE = 20;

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
if (payload.stop_hook_active) process.exit(0);

const root = findRoot(payload.cwd || process.cwd());
if (!root) process.exit(0);
const HOME = homedir();

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

function activeStyle() {
  for (const f of [join(root, '.claude', 'settings.local.json'), join(root, '.claude', 'settings.json'), join(HOME, '.claude', 'settings.json')]) {
    const cfg = readJson(f);
    if (cfg && typeof cfg.outputStyle === 'string' && cfg.outputStyle) return cfg.outputStyle;
  }
  return null;
}

const style = activeStyle();
if (style !== null && style !== STYLE) process.exit(0);

const answer = typeof payload.last_assistant_message === 'string' ? payload.last_assistant_message : '';
if (!answer.trim()) process.exit(0);
const chars = answer.length;
const lineCount = answer.split('\n').length;
if (chars < MIN_CHARS && lineCount < MIN_LINES) process.exit(0);

function log(what) {
  try {
    const dir = join(HOME, '.claude', 'agent-harness', 'logs');
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'prostymi-slovami.log'), `${new Date().toISOString()}\t${what}\tзнаков=${chars}\tстрок=${lineCount}\n`);
  } catch { /* журнал не критичен */ }
}

if (answer.includes(METKA)) {
  const after = answer.slice(answer.indexOf(METKA) + METKA.length).replace(/^[*:\s]+/, '');
  const end = after.search(/\n\s*---|\n\s*\n/);
  const block = (end === -1 ? after : after.slice(0, end)).trim();
  const words = block.split(/\s+/).filter(Boolean);
  const sentences = block.split(/(?<=[.!?…])\s+/).filter((p) => p.trim());
  const longest = Math.max(0, ...sentences.map((p) => p.split(/\s+/).filter(Boolean).length));
  const action = /От\s+тебя\s+(нужно|ничего\s+не\s+нужно)/i.test(block);
  const notes = [];
  if (!action) notes.push('нет последней фразы «От тебя нужно: …» или «От тебя ничего не нужно»');
  if (words.length > MAX_WORDS) notes.push(`в блоке ${words.length} слов, а надо до 45`);
  if (longest > MAX_SENTENCE) notes.push(`самое длинное предложение — ${longest} слов, а надо до 12`);
  if (!notes.length) process.exit(0);
  log(`блок: ${notes.length} замечаний`);
  process.stderr.write(
    `Блок «Простыми словами» не читается: ${notes.join('; ')}. `
    + 'Выведи ТОЛЬКО этот блок заново: 2–3 предложения до 12 слов, всего до 45 слов, '
    + 'последним — «От тебя нужно: …» или «От тебя ничего не нужно». Без путей, команд, английских слов и терминов.\n',
  );
  process.exit(2);
}

log('блока нет');
process.stderr.write(
  `Ответ длинный (${chars} знаков, ${lineCount} строк), а блока «**Простыми словами:**» в нём нет. `
  + 'Выведи ТОЛЬКО этот блок: 2–3 предложения до 12 слов для человека без опыта разработки — что случилось и что это значит для него, '
  + 'последним — «От тебя нужно: …» или «От тебя ничего не нужно». Без путей к файлам, команд, кода и английских слов. Технический ответ не повторяй.\n',
);
process.exit(2);

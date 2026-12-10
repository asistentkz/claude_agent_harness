#!/usr/bin/env node
// Stop: ответ кончается вопросом, на который человек всегда отвечает «да» («продолжаем?»), или техническим
// выбором, который он не оценит. Один раз возвращаем агенту (код 2): реши сам, назови допущение, продолжай.
// Настоящие остановки (отправка наружу, приёмка, поведение продукта) не ловятся. Вне проекта — код 0 и тишина.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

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
if (!findRoot(payload.cwd || process.cwd())) process.exit(0);

const answer = typeof payload.last_assistant_message === 'string' ? payload.last_assistant_message : '';
if (!answer.trim()) process.exit(0);
const tail = answer.slice(-600);

const CONTINUE = /(^|[.!…:\n])\s*[*_]*\s*(ну\s+что,?\s*)?(продолжа(ем|ть)|переходи(м|ть)( к [^?\n]{0,30})?|запуска(ем|ть)|начина(ем|ть)|приступа(ем|ть)|двига(емся|ться) дальше|идём дальше|делаем дальше|дальше по плану)[^?\n]{0,25}\?\s*[*_]*\s*$/i;
const TECH = /(как(ую|ой|ие) (библиотек|формат хранения|базу данных|фреймворк|пакет|порт|способ хранения)|разделить ли (код|файл)|вынести ли|SQLite или|Postgres(QL)? или|REST или|gRPC или|ORM или|какой стек)[^?\n]{0,100}\?/i;
const REAL_STOP = /(отправля|отправ(им|ить|ку|ке)|выкладыва|выкат|на боевой|опубликов|публику|push|приёмк|годится|принима(ешь|ете)|заказчик|пользовател|показыва|удал(им|ить|яем)|данные людей)/i;

const found = CONTINUE.exec(tail) ?? TECH.exec(tail);
if (!found) process.exit(0);
const phrase = found[0].replace(/^[.!…:\s]+/, '');
if (CONTINUE.test(tail) && /\sили\s/i.test(phrase)) process.exit(0);
if (REAL_STOP.test(tail)) process.exit(0);

try {
  const dir = join(homedir(), '.claude', 'agent-harness', 'logs');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'ritorika.log'), `${new Date().toISOString()}\t${phrase.replace(/\s+/g, ' ')}\n`);
} catch { /* журнал не критичен */ }

const kind = CONTINUE.test(phrase) ? 'вопрос «продолжаем?»' : 'технический выбор';
process.stderr.write(
  `Ответ кончается вопросом, на который человек ответит «да» не читая (${kind}: «${phrase.trim()}»). `
  + 'Человек без опыта разработки не принимает технических решений и не подтверждает переход к следующему шагу внутри фазы. '
  + 'Реши сам, назови допущение одной строкой и продолжай. Если это настоящая остановка — вопрос о поведении продукта, '
  + 'приёмка, разрешение отправить наружу — переформулируй обычными словами и с ценой обоих вариантов.\n',
);
process.exit(2);

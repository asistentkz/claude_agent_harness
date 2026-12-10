#!/usr/bin/env node
// Пакет контекста одной задачи: один файл из документов, нужных этой задаче, с хэшем каждого источника.
// Документ поменялся после сборки — --check красный. Пакет живёт в .harness-pack/, не коммитится и не правится руками.
//   node context-pack.mjs <номер задачи> [--side back|front]
//   node context-pack.mjs --check
//   node context-pack.mjs --clean
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { artifactPath } from './lib/artifacts.mjs';
import { HARNESS_ROOT, findProjectRoot, loadManifest } from './lib/project.mjs';

const root = findProjectRoot();
if (!root) {
  console.error('Не нашёл project.yaml со строкой «harness: agent-harness» — запусти из папки проекта.');
  process.exit(1);
}
const PACK_DIR = join(root, '.harness-pack');
const args = process.argv.slice(2);
const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);
const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const fwd = (p) => p.split(sep).join('/');

// файлы харнесса — с пометкой «харнесс:», проекта — от корня проекта
const sourceKey = (abs) => (abs.startsWith(HARNESS_ROOT + sep) && !abs.startsWith(root + sep) ? `харнесс:${fwd(relative(HARNESS_ROOT, abs))}` : fwd(relative(root, abs)));
const sourcePath = (key) => (key.startsWith('харнесс:') ? join(HARNESS_ROOT, ...key.slice(8).split('/')) : join(root, ...key.split('/')));

const removePacks = () => {
  if (!existsSync(PACK_DIR)) return 0;
  const packs = readdirSync(PACK_DIR).filter((f) => /^zadacha-.*\.md$/.test(f));
  for (const f of packs) rmSync(join(PACK_DIR, f));
  return packs.length;
};

if (args.includes('--clean')) {
  const n = removePacks();
  console.log(n ? `пакет удалён (${n})` : 'пакета не было');
  process.exit(0);
}

if (args.includes('--check')) {
  const packs = existsSync(PACK_DIR) ? readdirSync(PACK_DIR).filter((f) => /^zadacha-.*\.md$/.test(f)) : [];
  if (!packs.length) {
    console.log('пакета нет — проверять нечего');
    process.exit(0);
  }
  let stale = false;
  for (const name of packs) {
    const rows = [...read(join(PACK_DIR, name)).matchAll(/^\|\s*`([^`]+)`\s*\|\s*`([0-9a-f]{12})`\s*\|$/gm)];
    if (!rows.length) {
      console.log(`  x ${name}: нет таблицы источников — пакет собран не этим скриптом`);
      stale = true;
    }
    for (const [, key, was] of rows) {
      const p = sourcePath(key);
      if (!existsSync(p)) console.log(`  ! ${name}: источник ${key} не найден — его свежесть не проверена`);
      else if (hash(read(p)) !== was) {
        console.log(`  x ${name}: ${key} изменился после сборки пакета`);
        stale = true;
      }
    }
  }
  if (stale) {
    const m = packs[0].match(/^zadacha-(?:(back|front)-)?(.+)\.md$/);
    console.log(`Агенты задачи работают по старой версии документов. Пересобери: node .harness/scripts/context-pack.mjs ${m ? `${m[2]}${m[1] ? ` --side ${m[1]}` : ''}` : '<номер>'}`);
    process.exit(1);
  }
  console.log('пакет свежий');
  process.exit(0);
}

const ALIAS = { бэк: 'back', фронт: 'front', back: 'back', front: 'front' };
const sideIdx = args.indexOf('--side');
const sideArg = sideIdx !== -1 ? ALIAS[args[sideIdx + 1]] : null;
if (sideIdx !== -1 && !sideArg) {
  console.error(`--side принимает back или front, а не «${args[sideIdx + 1]}»`);
  process.exit(1);
}
const n = args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '--side');
if (!n) {
  console.error('Нужен номер задачи: node .harness/scripts/context-pack.mjs <номер> [--side back|front]');
  process.exit(1);
}

const manifest = await loadManifest(root);
const docOf = (key) => {
  const rel = artifactPath(key);
  const p = rel ? join(root, ...rel.split('/')) : null;
  return p && existsSync(p) ? p : null;
};
const TZ = { back: 'tz_back', front: 'tz_front' };
const taskRe = new RegExp(`^###\\s+Задача\\s+${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[:.]`, 'm');

// блок до следующего заголовка того же уровня или выше; «#» внутри блока кода — не заголовок
function blockAt(text, start, level) {
  const lines = text.slice(start).split('\n');
  const head = new RegExp(`^#{1,${level}}\\s`);
  let code = false;
  let end = lines.length;
  for (let i = 1; i < lines.length; i += 1) {
    if (/^\s*(```|~~~)/.test(lines[i])) code = !code;
    else if (!code && head.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(0, end).join('\n').trimEnd();
}
const demote = (b) => b.replace(/^(#{2,5}) /gm, '#$1 ');
const sectionsExceptTasks = (text) => [...text.matchAll(/^##\s+.+$/gm)].filter((m) => !/Задачи/i.test(m[0])).map((m) => demote(blockAt(text, m.index, 2)));

const keys = sideArg ? [TZ[sideArg], 'tz_obshchee'] : ['tz_back', 'tz_front', 'tz_obshchee'];
const candidates = keys.map(docOf).filter(Boolean).map((p) => ({ p, text: read(p) })).filter(({ text }) => taskRe.test(text));
if (!candidates.length) {
  console.error(`Задача ${n} не нашлась в тех-заданиях (${keys.map((k) => artifactPath(k)).join(', ')}): ищется заголовок «### Задача N: …»`);
  process.exit(1);
}
if (candidates.length > 1 && !sideArg) {
  console.error(`Задача ${n} есть в нескольких документах: ${candidates.map((c) => fwd(relative(root, c.p))).join(', ')} — укажи --side back|front`);
  process.exit(1);
}
const task = candidates[0];
const taskBlock = blockAt(task.text, task.text.search(taskRe), 3);
const title = taskBlock.split('\n')[0].replace(/^###\s+/, '');
const blockSide = ALIAS[taskBlock.match(/\*\*Сторона:\*\*\s*(бэк|фронт|back|front)/)?.[1]] ?? null;
if (blockSide && sideArg && blockSide !== sideArg) {
  console.error(`Задача ${n} — сторона «${blockSide}», а просили «${sideArg}»: сверь номер с доской.`);
  process.exit(1);
}
const side = blockSide ?? sideArg;
if (!side) {
  console.error(`У задачи ${n} не указана сторона («**Сторона:** back» или «front») — ревью не выберет чек-лист.`);
  process.exit(1);
}

const sources = [task.p];
const parts = [];
const gaps = [];
const obshchee = docOf('tz_obshchee');
if (obshchee) {
  if (obshchee !== task.p) sources.push(obshchee);
  const got = sectionsExceptTasks(read(obshchee));
  if (got.length) parts.push(['Контракт — общее ТЗ без списка задач', got.join('\n\n')]);
  else gaps.push('в общем ТЗ нет ни одного раздела «## …»');
} else gaps.push(`нет ${artifactPath('tz_obshchee')} — контракт в пакет не попал`);
if (task.p !== obshchee) {
  const got = sectionsExceptTasks(read(task.p));
  if (got.length) parts.push([`ТЗ стороны — ${fwd(relative(root, task.p))} без списка задач`, got.join('\n\n')]);
}

if (side === 'front') {
  const dizayn = docOf('dizayn_tz');
  if (dizayn) sources.push(dizayn);
  parts.push(['Экраны', [
    dizayn ? `Открой \`${fwd(relative(root, dizayn))}\` целиком: экраны, компоненты, тексты дословно, состояния.` : 'ТЗ дизайнера не нашлось — спроси ведущего, по чему строится экран.',
    `Как выглядит — \`${artifactPath('maket_itog') ?? artifactPath('maket')}\`. Метки data-qa на корне экрана и интерактивных элементах обязательны (ui-lint).`,
  ].join('\n')]);
}

const lang = manifest?.backend?.language;
const profile = lang ? join(HARNESS_ROOT, 'guides', 'profiles', `${lang}.md`) : null;
if (profile && existsSync(profile)) {
  sources.push(profile);
  parts.push([`Стандарты — профиль ${lang}`, demote(read(profile).replace(/^# .*\n+/, '')).trimEnd()]);
} else gaps.push(`профиля guides/profiles/${lang ?? '?'}.md нет — действуют общие правила харнесса`);
if (manifest?.storage?.type === 'postgres') parts.push(['Своя база', 'Прочитай `.harness/guides/own-db.md` целиком до первой миграции.']);
if (manifest?.auth === 'own-accounts') parts.push(['Вход', 'Вход людей — строго по `.harness/guides/auth.md`.']);

const ZAPRETY = [
  'ЗАПРЕТЫ, без исключений:',
  '1. Файлы с секретами (.env, keys.json, credentials.json, Config.php, config.py и любые',
  '   конфиги с паролями и токенами) не править никаким способом — ни редактором, ни через',
  '   оболочку. Нужна новая переменная — верни это в оговорках текстом.',
  '   Значения секретов в ответ не печатать.',
  '2. Git не трогать: ни коммит, ни отправку, ни ветки. Git — у ведущего.',
  '3. Править только то, что названо в задании. Попутных улучшений не делать.',
].join('\n');

const out = [
  `# Пакет контекста: ${title}`,
  '',
  `Собран ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC скриптом \`context-pack.mjs\`. Руками не правится: пересобирается.`,
  'Расходится с источником — прав источник, а пакет устарел: скажи ведущему.',
  '',
  `- **Сторона:** ${side} — ревью кода в режиме \`${side}\``,
  `- **Стек:** ${lang ?? '—'} · frontend ${manifest?.frontend?.kind ?? '—'} · **объём:** ${manifest?.scope ?? '—'}`,
  `- **Задача из:** \`${fwd(relative(root, task.p))}\``,
  '',
  '## Задача',
  '',
  taskBlock,
  '',
  ...parts.flatMap(([h, body]) => [`## ${h}`, '', body, '']),
  '## Запреты — дословно в задание каждому агенту',
  '',
  '```',
  ZAPRETY,
  '```',
  '',
  ...(gaps.length ? ['## Чего в пакете нет', '', ...gaps.map((g) => `- ${g}`), ''] : []),
  '## Источники',
  '',
  '| Файл | Хэш |',
  '|---|---|',
  ...sources.map((p) => `| \`${sourceKey(p)}\` | \`${hash(read(p))}\` |`),
  '',
].join('\n');

mkdirSync(PACK_DIR, { recursive: true });
removePacks();
writeFileSync(join(PACK_DIR, '.gitignore'), '*\n');
const fileName = `zadacha-${sideArg ? `${side}-` : ''}${n}.md`;
writeFileSync(join(PACK_DIR, fileName), out);
console.log(`пакет задачи ${n} (${side}): .harness-pack/${fileName} — источников ${sources.length}, строк ${out.split('\n').length}`);
for (const g of gaps) console.log(`  ! ${g}`);

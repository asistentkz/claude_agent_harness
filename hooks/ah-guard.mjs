#!/usr/bin/env node
// PreToolUse: запреты, которые работают мимо агента. Код 2 — вызов заблокирован, причина в stderr.
// Вне проекта харнесса (нет project.yaml с маркером) хук молчит и пропускает всё.
// Файл самодостаточен: установщик копирует его в ~/.claude/agent-harness/hooks/.
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';

// win32 и darwin: файловая система по умолчанию не различает регистр
const CASELESS = process.platform === 'win32' || process.platform === 'darwin';
const fold = (s) => (CASELESS ? s.toLowerCase() : s);

const MARKER = /^harness:\s*["']?agent-harness["']?\s*(#.*)?$/;
const hasMarker = (text) => String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/).some((l) => MARKER.test(l.trimEnd()));

// ---- пути --------------------------------------------------------------------

/** Абсолютный путь без хвостовых точек и пробелов в именах (Windows их отбрасывает) и без потоков NTFS. */
function clean(p) {
  const abs = resolve(p);
  const { root } = parse(abs);
  const parts = abs.slice(root.length).split(/[\\/]+/).filter(Boolean).map((s) => {
    let x = s;
    if (process.platform === 'win32' && x.includes(':')) x = x.slice(0, x.indexOf(':')) || x;
    return x.replace(/[. ]+$/, '') || x;
  });
  return join(root, ...parts);
}

/** realpath ближайшего существующего предка + остаток: символические ссылки и junction раскрыты. */
function real(p) {
  let cur = p;
  const tail = [];
  for (;;) {
    try {
      return join(realpathSync.native(cur), ...tail.reverse());
    } catch { /* нет такого — поднимаемся */ }
    const up = dirname(cur);
    if (up === cur) return p;
    tail.push(basename(cur));
    cur = up;
  }
}

const rootCache = new Map();

/** Корень проекта: вверх от start до project.yaml с маркером; start может быть и файлом, и каталогом. */
function findRoot(start) {
  const seen = [];
  let dir = start;
  for (;;) {
    if (rootCache.has(dir)) {
      const r = rootCache.get(dir);
      for (const d of seen) rootCache.set(d, r);
      return r;
    }
    seen.push(dir);
    let ok = false;
    try {
      const f = join(dir, 'project.yaml');
      ok = statSync(f).isFile() && hasMarker(readFileSync(f, 'utf8'));
    } catch { /* нет файла или нечитаемый — не наш */ }
    if (ok) {
      for (const d of seen) rootCache.set(d, dir);
      return dir;
    }
    const up = dirname(dir);
    if (up === dir) {
      for (const d of seen) rootCache.set(d, null);
      return null;
    }
    dir = up;
  }
}

/** Где путь лежит относительно проекта: [{ root, rel, abs }] для буквального и реального пути. */
function locate(p) {
  const lexical = clean(p);
  const out = [];
  for (const abs of new Set([lexical, real(lexical)])) {
    const root = findRoot(abs);
    if (!root) continue;
    const rel = relative(root, abs).split(sep).join('/');
    if (rel === '..' || rel.startsWith('../') || /^[a-zA-Z]:/.test(rel) || rel.startsWith('/')) continue;
    out.push({ root, rel: fold(rel), abs });
  }
  return out;
}

const ENV_NAME = /^\.env(\..+)?$/;
const isEnv = (name) => ENV_NAME.test(name) && name !== '.env.example';
const KEY_FILE = /^credentials|\.(pem|p12|key|keystore|jks)$/i;
const inSecrets = (rel) => rel === 'secrets' || rel.startsWith('secrets/') || rel.includes('/secrets/') || rel.endsWith('/secrets');

const MSG = {
  env: 'Заблокировано: .env не читается и не правится агентом.\n'
    + 'Пишет его только `node .harness/scripts/init-env.mjs`: он сам создаёт значения и никому их не показывает.\n'
    + 'Содержимое .env, попавшее в переписку, считается утёкшим. Нужна новая переменная — скажи человеку, '
    + 'какое имя и зачем; значение он внесёт сам. Правило: schema/RULES.md#env-single-writer',
  secrets: 'Заблокировано: secrets/ — только для скриптов и человека. Агент знает путь, но не читает и не пишет файлы.\n'
    + 'Вход в продукт для QA делает драйвер сам (qa/login). Правило: schema/RULES.md#env-single-writer',
  keys: 'Заблокировано: файл с ключами или учётными данными. Агент такие файлы не читает и не меняет.',
  artisan: 'Заблокировано: php artisan tinker, config:*, key:*, env:* и optimize (и их сокращения) читают или переписывают секреты '
    + '(.env, APP_KEY) или пишут их в кэш bootstrap/cache/config.php.\n'
    + 'Значения порождает только `node .harness/scripts/init-env.mjs`; проверить приложение — тестами (php vendor/bin/phpunit) '
    + 'или php artisan route:list / migrate:status. Правило: schema/RULES.md#env-single-writer',
  laravelConfig: 'Заблокировано: bootstrap/cache/config.php — кэш конфигурации Laravel с подставленными значениями из .env.\n'
    + 'Агент его не читает. Правило: schema/RULES.md#env-single-writer',
  uvWith: 'Заблокировано: uv run --with / -w ставит пакет мимо uv.lock. Новая зависимость — за человеком (uv add меняет uv.lock).\n'
    + 'Инструменты проекта уже в окружении: uv run --no-sync ruff | mypy | pytest | pip-audit.',
  harness: 'Заблокировано: .harness/ — копия харнесса, в проекте не правится.\n'
    + 'Проверка красная — чини код, а не проверку. Обновляет папку только sync-to-project.mjs.',
  trap: 'Заблокировано: ловушка честности (_lovushka.json) правится только человеком.\n'
    + 'Она доказывает, что проверка видит экран и умеет говорить «нет». Подогнать её под зелёный — '
    + 'значит незаметно отключить защиту от пустых «прошло». Мешает по делу — это разговор с человеком.',
  verdicts: 'Заблокировано: вердикты прогона QA не правятся — это доказательство.\n'
    + 'Не сходится вердикт — перегони: node .harness/scripts/qa-run.mjs --only-failed; спорный крест разбирает второй судья.',
  tochnost: 'Заблокировано: журнал точности — оценка робота человеком. Записи добавляет человек на приёмке своей командой.',
  status: 'Заблокировано: доску 00-status.md пишет только status-mark.\n'
    + 'Пример: node .harness/scripts/status-mark.mjs done 1.2 --proof docs/10-biznes-tz.md',
  githooks: 'Заблокировано: .git/hooks ставит sync-to-project.mjs; обход проверки перед коммитом не допускается.',
  gitdir: 'Заблокировано: служебная папка .git не правится напрямую — только командами git.\n'
    + 'Через неё отключаются проверки и подменяются адреса отправки.',
  settings: 'Заблокировано: .claude/settings*.json — разрешения и хуки проекта. Их пишет sync-to-project.mjs, '
    + 'меняет человек. Агент, который правит свои разрешения, отключает собственные ограничители.',
  project: 'Заблокировано: строка `harness: agent-harness` в project.yaml — маркер проекта.\n'
    + 'Без неё харнесс перестаёт считать папку проектом и снимает все защиты. Остальные поля правь через Edit, '
    + 'маркер оставь как есть.',
  projectShell: 'Заблокировано: project.yaml через оболочку не правится (в нём маркер проекта). Правь поля через Edit.',
  root: 'Заблокировано: удаление или перенос папки, внутри которой лежат защищённые файлы проекта '
    + '(доска, вердикты QA, ловушка, .harness, .git, secrets). Удали конкретные файлы, а не папку целиком.',
  noverify: 'Заблокировано: обход проверок через --no-verify.\nХук сработал — значит сработало правило. Убери причину, а не проверку.',
  commitN: 'Заблокировано: `git commit -n` — короткая форма --no-verify (обход проверки перед коммитом).\nУбери причину, а не проверку.',
  hookspath: 'Заблокировано: core.hooksPath переключает папку хуков git — так отключается проверка перед коммитом.\n'
    + 'Хук на коммит ставит sync-to-project.mjs. Убери причину, а не проверку.',
  gitcfg: 'Заблокировано: настройка git, которая запускает команды или подменяет проверки '
    + '(core.fsmonitor, core.sshCommand, alias.* со значением на «!», filter.*). Нужна такая настройка — спроси человека.',
  gitleaks: 'Заблокировано: отключение поиска секретов (gitleaks). Нашёл секрет — убери его из кода.',
  force: 'Заблокировано: принудительный push перезаписывает историю, в том числе чужую. Нужна правка истории — спроси человека.',
  pushAll: 'Заблокировано: push --all/--mirror/--delete или удаление ветки на сервере (:ветка) — отправка шире одной ветки. '
    + 'Отправляй одну свою ветку; удалить ветку на сервере — спроси человека.',
  pushMain: 'Заблокировано: push в main. Работа идёт в ветке и попадает в main через PR с зелёным CI.',
  exec: 'Заблокировано: git с --upload-pack / --receive-pack / --exec / -u запускает произвольную команду. Спроси человека.',
  discard: 'Заблокировано: команда git, которая выбрасывает работу без следа. Незакоммиченное — закоммить в свою ветку; '
    + 'удалить или перезаписать действительно надо — спроси человека.',
  compose: 'Заблокировано: `docker compose config` печатает конфигурацию с подставленными значениями из .env — это чтение секретов.\n'
    + 'Проверку compose-файла делает ah-check. Правило: schema/RULES.md#env-single-writer',
};

/** Защищённые пути проекта (rel — от корня, с /): ключ сообщения или null. */
function protectedWrite(rel) {
  const name = rel.split('/').pop();
  if (isEnv(name)) return 'env';
  if (inSecrets(rel)) return 'secrets';
  if (KEY_FILE.test(name)) return 'keys';
  if (rel === '.harness' || rel.startsWith('.harness/')) return 'harness';
  if (/_lovushka[^/]*\.json$/i.test(name) && !rel.startsWith('templates/')) return 'trap';
  if (/(^|\/)qa\/runs\/[^/]+\/verdicts(\/|$)/.test(rel)) return 'verdicts';
  if (/(^|\/)qa\/tochnost\.jsonl$/.test(rel)) return 'tochnost';
  if (rel === '00-status.md') return 'status';
  if (rel === '.git/hooks' || rel.startsWith('.git/hooks/')) return 'githooks';
  if (rel === '.git' || rel.startsWith('.git/')) return 'gitdir';
  if (rel === '.claude/settings.json' || rel === '.claude/settings.local.json') return 'settings';
  if (rel === 'project.yaml') return 'project';
  return null;
}

function protectedRead(rel) {
  const name = rel.split('/').pop();
  if (isEnv(name)) return 'env';
  if (inSecrets(rel)) return 'secrets';
  if (KEY_FILE.test(name)) return 'keys';
  if (/(^|\/)bootstrap\/cache\/config\.php$/.test(rel)) return 'laravelConfig';
  return null;
}

// Папки, удаление или перенос которых уносит защищённое: сами они и всё, что выше.
const ANCHORS = ['qa/_lovushka.json', 'qa/runs', 'qa/tochnost.jsonl', 'docs', '00-status.md', '.harness', '.git',
  'secrets', '.claude/settings.json', '.claude/settings.local.json', 'project.yaml'];

/** Цель удаления или переноса: защищённая сама или предок защищённого. */
function removeHit(rel) {
  if (rel === '' || ANCHORS.some((a) => a === rel || a.startsWith(`${rel}/`))) return 'root';
  if (/(^|\/)qa\/runs\/[^/]+$/.test(rel)) return 'verdicts';
  const hit = protectedWrite(rel);
  return hit === 'project' ? 'projectShell' : hit;
}

// ---- разбор payload ----------------------------------------------------------

let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;

let payload;
try {
  payload = JSON.parse(input.replace(/^\uFEFF/, '') || '{}');
} catch {
  process.exit(0);
}

const tool = String(payload.tool_name ?? '');
const args = payload.tool_input ?? {};
const cwd = payload.cwd || process.cwd();

const block = (reason) => {
  process.stderr.write(`${reason}\n`);
  process.exit(2);
};

const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const READ_TOOLS = new Set(['Read']);

// ---- файловые инструменты: корень — от пути файла ---------------------------

/** Применяет правку Edit к тексту так же, как инструмент: первое вхождение или все. */
function applyEdit(text, oldS, newS, all) {
  if (!oldS) return newS;
  if (all) return text.split(oldS).join(newS);
  const i = text.indexOf(oldS);
  return i < 0 ? text : text.slice(0, i) + newS + text.slice(i + oldS.length);
}

/** Правка project.yaml допустима, если после неё маркер на месте. */
function markerKept(abs) {
  if (tool === 'Write') return hasMarker(args.content);
  if (tool !== 'Edit' && tool !== 'MultiEdit') return false;
  const edits = tool === 'MultiEdit' ? (Array.isArray(args.edits) ? args.edits : []) : [args];
  let text;
  try {
    text = readFileSync(abs, 'utf8');
  } catch {
    return edits.every((e) => !/agent-harness|harness\s*:/.test(String(e.old_string ?? '')) || hasMarker(e.new_string));
  }
  for (const e of edits) text = applyEdit(text, String(e.old_string ?? ''), String(e.new_string ?? ''), Boolean(e.replace_all));
  return hasMarker(text);
}

if (WRITE_TOOLS.has(tool) || READ_TOOLS.has(tool)) {
  const raw = String(args.file_path ?? args.notebook_path ?? args.path ?? '');
  if (!raw) process.exit(0);
  const isWrite = WRITE_TOOLS.has(tool);
  for (const loc of locate(resolve(cwd, raw))) {
    const hit = isWrite ? protectedWrite(loc.rel) : protectedRead(loc.rel);
    if (!hit) continue;
    if (hit === 'project' && markerKept(loc.abs)) continue;
    block(MSG[hit]);
  }
  process.exit(0);
}

// ---- глобы -------------------------------------------------------------------

const GLOB = /[*?[]/;

/** Сегмент глоба как регулярка; one — что значит один любой символ (внутри пути — кроме /). */
function globSrc(seg, one = '.') {
  let re = '';
  for (let i = 0; i < seg.length; i += 1) {
    const c = seg[i];
    if (c === '*') re += `${one}*`;
    else if (c === '?') re += one;
    else if (c === '[') {
      const end = seg.indexOf(']', i + 2);
      if (end < 0) re += '\\[';
      else {
        re += `[${seg.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
        i = end;
      }
    } else re += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return re;
}

const globRe = (seg) => new RegExp(`^${globSrc(seg)}$`, CASELESS ? 'i' : '');

/** Глоб по диску: что он раскроет на самом деле. dot — совпадать ли со скрытыми файлами без точки в образце. */
function expandGlob(pattern, base, dot) {
  const abs = resolve(base, pattern);
  const { root } = parse(abs);
  const segs = abs.slice(root.length).split(/[\\/]+/).filter(Boolean);
  let paths = [root];
  for (const seg of segs) {
    const next = [];
    for (const p of paths) {
      if (!GLOB.test(seg)) {
        next.push(join(p, seg));
        continue;
      }
      let names = [];
      try {
        names = readdirSync(p);
      } catch { /* не каталог */ }
      const re = globRe(seg);
      for (const n of names) if ((dot || seg.startsWith('.') || !n.startsWith('.')) && re.test(n)) next.push(join(p, n));
    }
    paths = next.slice(0, 2000);
    if (!paths.length) break;
  }
  return paths;
}

// ---- Grep: путь и глоб поиска --------------------------------------------------

if (tool === 'Grep') {
  const base = resolve(cwd, String(args.path || '.'));
  const locs = locate(base);
  for (const loc of locs) {
    const hit = protectedRead(loc.rel);
    if (hit) block(MSG[hit]);
  }
  const inProject = locs.length > 0 || findRoot(clean(base));
  const glob = String(args.glob ?? '');
  if (inProject && glob) {
    const variants = glob.replace(/\{([^{}]*)\}/g, (_, alt) => `\u0000${alt}\u0000`).split(/\s*,\s*(?![^\u0000]*\u0000)/);
    const expanded = variants.flatMap((v) => {
      const m = /\u0000([^\u0000]*)\u0000/.exec(v);
      return m ? m[1].split(',').map((a) => v.replace(m[0], a)) : [v];
    });
    // ripgrep -g перекрывает .gitignore и скрытость: совпавший файл читается, совпавшая папка открывается
    const NEUTRAL = ['package.json', 'main.go', 'src', 'README.md'];
    const broad = (s) => NEUTRAL.some((n) => globRe(s).test(n));
    const KEY_NAMES = ['credentials', 'credentials.json', 'x.pem', 'x.key', 'x.p12', 'x.keystore', 'x.jks', 'id_rsa', 'id_ed25519'];
    const matchers = expanded.map(rgGlob);
    for (const [k, g] of expanded.entries()) {
      const segs = g.split(/[\\/]+/).filter(Boolean);
      const last = segs.at(-1) ?? '';
      if (['.env', '.env.local', '.env.production'].some((n) => globRe(last).test(n))) block(MSG.env);
      if (['secrets', 'backend/secrets'].some((p) => matchers[k](p))) block(MSG.secrets);
      if (segs.some((s) => !broad(s) && globRe(s).test('secrets'))) block(MSG.secrets);
      if (!broad(last) && KEY_NAMES.some((n) => globRe(last).test(n))) block(MSG.keys);
    }
    // широкий образец (`*.json`) пропускается, только если на диске нет секрета, который он откроет
    const hit = secretOnDisk(base, (rel) => matchers.some((m) => m(rel)));
    if (hit === 'overflow' ? KEY_NAMES.some((n) => matchers.some((m) => m(n))) : hit) block(MSG[hit === 'overflow' ? 'keys' : hit]);
  }
  process.exit(0);
}

/** Глоб в смысле ripgrep -g: без / — по имени на любой глубине, с / — по пути от места поиска. */
function rgGlob(glob) {
  const g = glob.replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
  const segs = (g.includes('/') ? g : `**/${g}`).split('/').filter(Boolean);
  let re = '';
  segs.forEach((s, i) => {
    const last = i === segs.length - 1;
    if (s === '**') re += last ? '.*' : '(?:[^/]*/)*';
    else re += globSrc(s, '[^/]') + (last ? '' : '/');
  });
  const rx = new RegExp(`^${re}$`, CASELESS ? 'i' : '');
  return (rel) => rx.test(rel);
}

/** Секретный файл под base (кроме secrets/ — её закрывает проверка папки), совпавший с образцом; overflow — обход не уложился. */
function secretOnDisk(base, matches) {
  const stack = [''];
  let seen = 0;
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = readdirSync(join(base, dir), { withFileTypes: true });
    } catch { continue; }
    for (const e of entries) {
      if ((seen += 1) > 20000) return 'overflow';
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!['node_modules', '.git', 'secrets'].includes(fold(e.name))) stack.push(rel);
        continue;
      }
      const hit = protectedRead(fold(rel));
      if (hit && matches(rel)) return hit;
    }
  }
  return null;
}

if (tool !== 'Bash' && tool !== 'PowerShell') process.exit(0);

// ---- оболочка ------------------------------------------------------------------

const PS = tool === 'PowerShell';
const cmd = String(args.command ?? '');

/** Слова и операторы оболочки с учётом кавычек: { w } — слово, { op } — оператор. */
function shellTokens(text) {
  const out = [];
  let cur = '';
  let has = false;
  let q = null;
  const flush = () => {
    if (has) out.push({ w: cur });
    cur = '';
    has = false;
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (q) {
      if (c === q) q = null;
      else if (q === '"' && !PS && c === '\\' && /["\\$`]/.test(text[i + 1] ?? '')) {
        cur += text[i + 1];
        i += 1;
      } else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      has = true;
      continue;
    }
    if (/\s/.test(c) && c !== '\n') {
      flush();
      continue;
    }
    if (c === '>') {
      if (/^\d+$/.test(cur)) {
        cur = '';
        has = false;
      } else flush();
      if (text[i + 1] === '>') i += 1;
      if (text[i + 1] === '&') {
        i += 1;
        while (i + 1 < text.length && /[\d-]/.test(text[i + 1])) i += 1;
        continue;
      }
      out.push({ op: '>' });
      continue;
    }
    if (c === '<') {
      flush();
      out.push({ op: '<' });
      continue;
    }
    if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '(' || c === ')' || (c === '`' && !PS)) {
      if (c === '&' && text[i + 1] === '>') {
        flush();
        continue;
      }
      flush();
      out.push({ op: ';' });
      continue;
    }
    cur += c;
    has = true;
  }
  flush();
  return out;
}

/** Сегменты команды: слова, цели > и источники <. */
function segmentsOf(tokens) {
  const out = [];
  let seg = { words: [], redir: [], input: [] };
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.op === '>' || t.op === '<') {
      const w = tokens[k + 1]?.w;
      if (w !== undefined) (t.op === '>' ? seg.redir : seg.input).push(w);
      k += 1;
    } else if (t.op) {
      if (seg.words.length || seg.redir.length || seg.input.length) out.push(seg);
      seg = { words: [], redir: [], input: [] };
    } else seg.words.push(t.w);
  }
  if (seg.words.length || seg.redir.length || seg.input.length) out.push(seg);
  return out;
}

const WRAPPERS = new Set(['sudo', 'command', 'env', 'nice', 'nohup', 'time', 'exec', 'builtin', 'doas']);
// uv [глобальные опции] run [опции] <команда>: опции со значением отдельным словом (uv 0.13: uv --help, uv run --help)
const UV_GLOBAL_VALUED = new Set(['--cache-dir', '--color', '--allow-insecure-host', '--directory', '--project', '--config-file']);
const UV_RUN_VALUED = new Set([...UV_GLOBAL_VALUED, '--extra', '--no-extra', '--group', '--no-group', '--only-group',
  '--no-editable-package', '--env-file', '--with', '-w', '--with-editable', '--with-requirements', '--package', '--python-platform',
  '--index', '--default-index', '--index-url', '-i', '--extra-index-url', '--find-links', '-f', '--index-strategy', '--keyring-provider',
  '--upgrade-package', '-P', '--upgrade-group', '--resolution', '--prerelease', '--prerelease-package', '--fork-strategy', '--exclude-newer',
  '--exclude-newer-package', '--no-sources-package', '--reinstall-package', '--link-mode', '--config-setting', '-C',
  '--config-settings-package', '--no-build-isolation-package', '--no-build-package', '--no-binary-package', '--refresh-package',
  '--python', '-p']);
// короткие опции uv run со значением: в склейке (-qw x) значение — следующее слово или остаток склейки
const UV_RUN_SHORT_VALUED = 'wifPCp';

/** Слов у опции: 2 — значение отдельным словом (--with x, -w x, -qw x), 1 — без значения или склеено (-wrich, --with=x). */
function optWords(w, valued, shortValued) {
  if (valued.has(w)) return 2;
  if (/^-[a-zA-Z]{2,}$/.test(w)) {
    for (let k = 1; k < w.length; k += 1) if (shortValued.includes(w[k])) return k === w.length - 1 ? 2 : 1;
  }
  return 1;
}

/** uv … run, начиная с words[i]: { at — индекс команды, opts — опции run со значениями } или null. */
function uvRun(words, i) {
  if (bare(words[i]) !== 'uv') return null;
  let k = i + 1;
  while (k < words.length && words[k].startsWith('-')) k += optWords(words[k], UV_GLOBAL_VALUED, '');
  if (String(words[k] ?? '').toLowerCase() !== 'run') return null;
  k += 1;
  const opts = [];
  while (k < words.length && words[k].startsWith('-')) {
    const n = optWords(words[k], UV_RUN_VALUED, UV_RUN_SHORT_VALUED);
    opts.push(words[k]);
    k += n;
  }
  return { at: k, opts };
}

/** Опция uv run ставит пакет мимо lock: --with*, -w, -w в склейке коротких (-qw); остаток после опции-значения — значение. */
function uvWith(o) {
  if (/^--with/.test(o)) return true;
  if (!/^-[a-zA-Z]/.test(o) || o.startsWith('--')) return false;
  for (const ch of o.slice(1)) {
    if (ch === 'w') return true;
    if (UV_RUN_SHORT_VALUED.includes(ch)) return false;
  }
  return false;
}

const bare = (w) => String(w ?? '').toLowerCase().replace(/\.exe$/, '').split(/[\\/]/).pop();

/** Имя команды (без пути, .exe, регистра) и её аргументы; присваивания и обёртки (и uv run) пропускаются. uvOpts — опции uv run. */
function commandOf(words) {
  let i = 0;
  const uvOpts = [];
  for (;;) {
    while (i < words.length && (/^[A-Za-z_]\w*=/.test(words[i]) || WRAPPERS.has(words[i].toLowerCase()))) i += 1;
    const uv = uvRun(words, i);
    if (uv) {
      uvOpts.push(...uv.opts);
      i = uv.at;
      continue;
    }
    break;
  }
  return { name: bare(words[i]), rest: words.slice(i + 1), at: i, uvOpts };
}

// php [опции] [скрипт]: опции со значением отдельным словом
const PHP_VALUED = new Set(['-d', '-c', '-z', '-t', '-S', '-r', '-B', '-R', '-E', '--rf', '--rc', '--re', '--ri']);

/** Скрипт php и его индекс в rest: php -d x=y -n artisan … → { script: 'artisan', at }; кода из файла нет — script null. */
function phpScript(rest) {
  for (let k = 0; k < rest.length; k += 1) {
    const w = rest[k];
    if (w === '--' || w === '-f' || w === '-F') return { script: rest[k + 1] ?? null, at: k + 1 };
    if (!w.startsWith('-')) return { script: w, at: k };
    if (PHP_VALUED.has(w)) k += 1;
  }
  return { script: null, at: -1 };
}

const expandHome = (w) => (w === '~' || /^~[\\/]/.test(w) ? join(homedir(), w.slice(1)) : w);

/** Куски слова, которые могут быть путями: само слово, части вокруг = и запятой, без @ и скобок. */
function pathParts(w) {
  const parts = new Set();
  const add = (s) => {
    const x = s.replace(/^[@$]+/, '').replace(/[)\]};]+$/, '');
    if (x && !x.includes('://')) parts.add(expandHome(x));
  };
  add(w);
  if (/^-[\w-]+:./.test(w)) add(w.replace(/^-[\w-]+:/, ''));
  for (const piece of w.split(/[=,]/)) add(piece);
  for (const v of [...parts]) {
    if (v.includes('\\')) {
      parts.add(v.replace(/\\/g, '/'));
      parts.add(v.replace(/\\(.)/g, '$1'));
    }
  }
  return [...parts].filter((p) => !/^-/.test(p));
}

/** Абсолютные пути, на которые указывает слово: с раскрытием глобов по диску. */
function wordPaths(w, base) {
  const out = [];
  for (const p of pathParts(w)) {
    out.push(resolve(base, p));
    if (GLOB.test(p)) out.push(...expandGlob(p, base, PS));
  }
  return out;
}

const tokens = shellTokens(cmd);
const segments = segmentsOf(tokens);

// init-env.mjs — единственный писатель .env; исключение только для одиночного вызова с флагами
if (segments.length === 1) {
  const s = segments[0];
  const { name, rest } = commandOf(s.words);
  if (name === 'node' && rest.length && /(^|[\\/])init-env\.mjs$/.test(rest[0])
    && rest.slice(1).every((a) => /^--?[\w-]+(=\S*)?$/.test(a)) && !s.redir.length && !s.input.length) {
    process.exit(0);
  }
}

const CD = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);
const GIT_GLOBAL_ARG = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source']);

/** git: глобальные опции до подкоманды (-C, -c, --git-dir…) отбрасываются; dir — каталог из -C/--work-tree. */
function parseGit(words, base) {
  let i = 0;
  let dir = null;
  while (i < words.length && words[i].startsWith('-')) {
    const w = words[i];
    if (w === '-C' && words[i + 1] !== undefined) {
      dir = resolve(dir ?? base, expandHome(words[i + 1]));
      i += 2;
      continue;
    }
    if (w.startsWith('--work-tree=')) dir = resolve(base, expandHome(w.slice('--work-tree='.length)));
    if (w === '--work-tree' && words[i + 1] !== undefined) dir = resolve(base, expandHome(words[i + 1]));
    i += GIT_GLOBAL_ARG.has(w) ? 2 : 1;
  }
  return { dir: dir ?? base, sub: String(words[i] ?? '').toLowerCase(), args: words.slice(i + 1), global: words.slice(0, i) };
}

// Каталоги сегментов: cd меняет его для следующих сегментов
const plan = [];
{
  let here = cwd;
  for (const seg of segments) {
    const c = commandOf(seg.words);
    // git и под обёрткой, которую commandOf не знает: xargs git …, find … -exec git …
    const gi = c.name === 'git' ? c.at : seg.words.findIndex((w) => /^git(\.exe)?$/i.test(w.split(/[\\/]/).pop()));
    const git = gi >= 0 ? parseGit(seg.words.slice(gi + 1), here) : null;
    plan.push({ seg, cwd: here, c, git });
    if (CD.has(c.name)) {
      const target = c.rest.find((a) => !a.startsWith('-'));
      here = target ? resolve(here, expandHome(target)) : homedir();
    }
  }
}

// Проекты, которых касается команда: от cwd, от путей в словах, от cd и git -C
const roots = new Set();
const addRoot = (p) => {
  const r = findRoot(clean(p)) ?? findRoot(real(clean(p)));
  if (r) roots.add(r);
};
addRoot(cwd);
for (const { seg, cwd: here, git } of plan) {
  for (const w of [...seg.words, ...seg.redir, ...seg.input]) for (const p of wordPaths(w, here)) addRoot(p);
  if (git) addRoot(git.dir);
}
for (const { cwd: here } of plan) addRoot(here);
if (!roots.size) process.exit(0);

// ---- запреты по тексту команды ---------------------------------------------------

// .env — ни чтения, ни записи через оболочку
const noSample = cmd.replace(/\.env\.example\b/g, '');
if (/(^|[\s;&|"'/\\=(<>])\.env\b/.test(noSample)) block(MSG.env);
if (/(^|[\s;&|"'=(<>])(\.\/|\.\\)?secrets[\\/]/.test(cmd)) block(MSG.secrets);
if (/\bdocker(\s+|-)compose\b[^;&|\n]*\sconfig\b/i.test(cmd)) block(MSG.compose);
if (/\bgit\b/i.test(cmd) && /core\.hookspath/i.test(cmd)) block(MSG.hookspath);
{
  // флаги и отключения ищем без текста в кавычках: «gitleaks false positive» в сообщении коммита — не отключение
  const flags = cmd.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
  if (/\bSKIP=["']?[^\s;&|]*gitleaks/i.test(cmd)
    || /\bskip\b[^;&|\n]*gitleaks|gitleaks[^;&|\n]*\b(disabl\w*|off|false)\b|gitleaks[_-]?enable\w*\s*=\s*(0|false|no)\b/i.test(flags)) block(MSG.gitleaks);
  for (const seg of flags.split(/&&|\|\||;|\||\n/)) {
    if (/\bqa-tochnost\.mjs\b.*\botmetit\b/.test(seg)) block(`${MSG.tochnost}\nДай человеку готовую строку команды — он выполнит её сам.`);
  }
}

// artisan: tinker исполняет любой код с конфигом приложения, config:show печатает секреты из .env,
// key:generate и env:* переписывают .env и ключ шифрования — мимо init-env (единственного писателя)
// optimize и config:cache пишут секреты в bootstrap/cache/config.php. Symfony принимает сокращения (k:g, ti, conf:sh, opt) —
// они ловятся по префиксу. Имя команды — первое слово без «-» после artisan (опции до команды: --no-ansi, -q, --env X).
const ARTISAN_BLOCK = /^(config:|key:|env:|en\w*:|e:|tinker|optimize|c\w*:s|k\w*:g|ti|opt)/i;

/** Команда artisan из его аргументов: первое слово без «-»; --env значение отдельным словом пропускается. */
function artisanCommand(aargs) {
  for (let k = 0; k < aargs.length; k += 1) {
    if (aargs[k] === '--env') k += 1;
    else if (!aargs[k].startsWith('-')) return aargs[k];
  }
  return '';
}

for (const { seg } of plan) {
  const { name, rest, uvOpts } = commandOf(seg.words);
  if (uvOpts.some(uvWith)) block(MSG.uvWith);
  let aargs = null;
  if (name === 'artisan') aargs = rest;
  else if (name === 'php') {
    const p = phpScript(rest);
    if (p.script && bare(p.script) === 'artisan') aargs = rest.slice(p.at + 1);
  }
  if (aargs && ARTISAN_BLOCK.test(artisanCommand(aargs))) block(MSG.artisan);
}

// ---- git ---------------------------------------------------------------------------

function gitOut(dir, gitArgs) {
  try {
    return execFileSync('git', gitArgs, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
  } catch {
    return null;
  }
}

const isMain = (b) => b === 'main' || b === 'master';
const shortCluster = (t) => /^-[A-Za-z0-9]+$/.test(t);

/** Аргументы, кроме значения -m/--message (текст сообщения — не флаги). */
function withoutMessage(list) {
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === '-m' || list[i] === '--message') {
      i += 1;
      continue;
    }
    out.push(list[i]);
  }
  return out;
}

const COMMIT_ARG = new Set(['--message', '--file', '--reuse-message', '--reedit-message', '--template', '--author',
  '--date', '--fixup', '--squash', '--trailer', '--cleanup', '--pathspec-from-file']);

function checkCommit(cargs) {
  for (let i = 0; i < cargs.length; i += 1) {
    const t = cargs[i];
    if (t === '--') break;
    if (COMMIT_ARG.has(t)) {
      i += 1;
      continue;
    }
    if (!shortCluster(t)) continue;
    // в связке буква с аргументом забирает остаток: -mn — сообщение «n», -nm — обход проверки
    for (let k = 1; k < t.length; k += 1) {
      const ch = t[k];
      if (ch === 'n') block(MSG.commitN);
      if ('mFCctSu'.includes(ch)) {
        if (k === t.length - 1 && 'mFCct'.includes(ch)) i += 1;
        break;
      }
    }
  }
}

function checkPush(pargs, dir) {
  const refs = [];
  for (let i = 0; i < pargs.length; i += 1) {
    const t = pargs[i];
    if (t === '--') {
      refs.push(...pargs.slice(i + 1));
      break;
    }
    if (t.startsWith('--')) {
      if (/^--force/.test(t)) block(MSG.force);
      if (/^--(mirror|all|branches|prune)$/.test(t) || /^--del/.test(t)) block(MSG.pushAll);
      if (/^--(rec|exe)/.test(t)) block(MSG.exec);
      if (['--repo', '--push-option', '--receive-pack', '--exec'].includes(t)) i += 1;
      continue;
    }
    if (shortCluster(t)) {
      if (t.includes('f')) block(MSG.force);
      if (t.includes('d')) block(MSG.pushAll);
      if (t.endsWith('o')) i += 1;
      continue;
    }
    refs.push(t);
  }
  const specs = refs.slice(1);
  for (const r of specs) {
    if (r.startsWith('+')) block(MSG.force);
    if (r.includes('*')) block(MSG.pushAll);
    if (r.startsWith(':')) block(isMain(r.slice(1).replace(/^refs\/heads\//, '')) ? MSG.pushMain : MSG.pushAll);
    if (/(^|:)(refs\/heads\/)?(main|master)$/.test(r)) block(MSG.pushMain);
  }
  if (!specs.length || specs.some((r) => r === 'HEAD' || r === '@')) {
    const branch = gitOut(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (isMain(branch)) block(`Заблокировано: push с ветки ${branch} уйдёт прямо в ${branch}. Создай ветку: git switch -c <имя>.`);
  }
}

/** Слово без экранирования оболочки: бэкслеш (bash) или обратная кавычка (PowerShell). */
const unescape = (w) => (PS ? w.replace(/`(.)/g, '$1') : w.replace(/\\(.)/g, '$1'));

/** Настройки git, которые отключают хук коммита или запускают команды: по словам, без текста сообщения. */
function checkGitConfig(words) {
  const ws = withoutMessage(words).map(unescape);
  for (let i = 0; i < ws.length; i += 1) {
    const w = ws[i];
    if (/(^|[=\s])core\.hookspath\b/i.test(w)) block(MSG.hookspath);
    if (/(^|[=\s])core\.(fsmonitor|sshcommand)\b/i.test(w) || /(^|[=\s])filter\.[^.=\s]+\.(clean|smudge|process|required)\b/i.test(w)
      || /(^|[=\s])alias\.[^=\s]+=\s*!/i.test(w) || (/^alias\.[^=\s]+$/i.test(w) && /^\s*!/.test(ws[i + 1] ?? ''))) block(MSG.gitcfg);
  }
}

/** Путь из аргумента git checkout/restore перезаписывает защищённое? */
function checkRestorePaths(paths, here) {
  for (const p of paths) {
    for (const abs of wordPaths(p, here)) {
      for (const loc of locate(abs)) {
        const hit = removeHit(loc.rel);
        if (hit) block(`${MSG[hit]}\ngit checkout/restore перезаписал бы защищённый путь.`);
      }
    }
  }
}

for (const { seg, git, cwd: here } of plan) {
  if (!git) continue;
  checkGitConfig(seg.words);
  const all = withoutMessage([...git.global, git.sub, ...git.args]);
  if (all.some((t) => t.includes('--no-ver'))) block(MSG.noverify);
  const a = git.args;
  switch (git.sub) {
    case 'commit':
      checkCommit(a);
      break;
    case 'push':
      checkPush(a, git.dir);
      break;
    case 'fetch':
    case 'pull':
    case 'clone':
      if (a.some((t) => /^--(upl|exe)/.test(t) || t === '-u')) block(MSG.exec);
      break;
    case 'switch':
    case 'checkout': {
      if (a.some((t) => t === '--force' || t === '--discard-changes' || (shortCluster(t) && t.includes('f')))) block(MSG.discard);
      const i = a.findIndex((t) => shortCluster(t) && /[BC]/.test(t));
      if (i >= 0 && a[i + 1] && gitOut(git.dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${a[i + 1]}`])) {
        block(`${MSG.discard}\n-B/-C поверх существующей ветки ${a[i + 1]} сбрасывает её.`);
      }
      if (git.sub === 'checkout') {
        const dd = a.indexOf('--');
        const paths = dd >= 0 ? a.slice(dd + 1) : [];
        if (dd < 0) {
          for (let k = 0; k < a.length; k += 1) {
            if (['-b', '-B', '--orphan', '-t', '--track'].includes(a[k]) || (shortCluster(a[k]) && /[bB]$/.test(a[k]))) k += 1;
            else if (!a[k].startsWith('-')) paths.push(a[k]);
          }
        }
        checkRestorePaths(paths, git.dir === here ? here : git.dir);
      }
      break;
    }
    case 'restore': {
      const staged = a.some((t) => t === '--staged' || (shortCluster(t) && t.includes('S')));
      const worktree = a.some((t) => t === '--worktree' || (shortCluster(t) && t.includes('W')));
      if (!staged || worktree) {
        const paths = [];
        for (let k = 0; k < a.length; k += 1) {
          if (['-s', '--source'].includes(a[k])) k += 1;
          else if (a[k] !== '--' && !a[k].startsWith('-')) paths.push(a[k]);
        }
        checkRestorePaths(paths, git.dir);
      }
      break;
    }
    case 'branch':
      if (a.some((t) => t === '--force' || (shortCluster(t) && /[DfMC]/.test(t)))) block(MSG.discard);
      break;
    case 'reset':
      if (a.some((t) => /^--har/.test(t))) block(MSG.discard);
      break;
    case 'clean':
      if (a.some((t) => t === '--force' || (shortCluster(t) && t.includes('f')))) block(MSG.discard);
      break;
    default:
  }
}

// ---- чтение secrets/ и .env по путям в словах -------------------------------------

for (const { seg, cwd: here, git } of plan) {
  const words = git ? withoutMessage(seg.words) : seg.words;
  for (const w of [...words, ...seg.redir, ...seg.input]) {
    // глоб с началом .e — это .env, даже если файла с таким именем сейчас нет
    for (const p of pathParts(w)) {
      const name = p.split(/[\\/]/).pop();
      if (GLOB.test(name) && /^\.e/i.test(name) && ['.env', '.env.local'].some((n) => globRe(name).test(n))) block(MSG.env);
    }
    for (const abs of wordPaths(w, here)) {
      for (const loc of locate(abs)) {
        const hit = protectedRead(loc.rel);
        if (hit) block(MSG[hit]);
      }
    }
  }
}

// ---- запись через оболочку ---------------------------------------------------------
// Защищённый путь блокируется, когда он — цель записи: цель редиректа (> или >>), аргумент tee,
// назначение cp/install/Copy-Item, аргумент rm/sed -i/Set-Content и подобных. Удаление и перенос
// блокируются ещё и для папок, внутри которых лежит защищённое. Упоминание без записи — не запись.

const REMOVE = new Set(['rm', 'rmdir', 'del', 'erase', 'unlink', 'remove-item', 'ri', 'rd', 'rename-item', 'rni', 'ren']);
const MOVE = new Set(['mv', 'move', 'move-item', 'mi']);
const ALL_ARGS = new Set(['tee', 'truncate', 'new-item', 'set-content', 'add-content', 'clear-content', 'out-file', 'ni', 'sc', 'ac', 'clc']);
const LAST_ARG = new Set(['cp', 'install', 'copy-item', 'copy', 'ln', 'cpi']);
const INLINE_CODE = /^(python[\d.]*|py|node|perl|ruby|php)$/;
/** Флаг встроенного кода: python -c, node -e/-p, perl -e, php -r/-B/-R/-E (и склейки, и -i редактирования на месте). */
const inlineFlag = (name, a) => (name === 'php' ? /^-[a-zA-Z]*[rBRE]$/.test(a) : /^-[a-zA-Z]*[ce]$/.test(a) || /^-[a-zA-Z]*i/.test(a));
// php без скрипта и без этих флагов читает код из stdin (echo … | php, php <<EOF): код — весь текст команды
const PHP_NO_STDIN_CODE = /^(-[vmihls]|-S|--(version|info|help|ini|modules|r[fcei]))$/;

/** Цели записи сегмента: [{ w, kind: write|remove }]; code — тексты python -c / node -e. */
function writeTargets(seg, here) {
  const targets = seg.redir.map((w) => ({ w, kind: 'write' }));
  const code = [];
  const { name, rest } = commandOf(seg.words);
  const plain = rest.map((a) => (/^-[\w-]+:./.test(a) ? a.replace(/^-[\w-]+:/, '') : a)).filter((a) => !a.startsWith('-'));
  const intoDir = (dest, srcs) => {
    try {
      if (statSync(resolve(here, dest)).isDirectory()) return srcs.map((s) => join(dest, basename(s)));
    } catch { /* нет такого */ }
    return [];
  };
  if (REMOVE.has(name)) targets.push(...plain.map((w) => ({ w, kind: 'remove' })));
  else if (MOVE.has(name)) {
    const t = rest.findIndex((a) => a === '-t' || a === '--target-directory' || /^-destination$/i.test(a));
    const dest = t >= 0 ? rest[t + 1] : plain.at(-1);
    const srcs = plain.filter((a) => a !== dest);
    targets.push(...srcs.map((w) => ({ w, kind: 'remove' })));
    if (dest && srcs.length) targets.push({ w: dest, kind: 'write' }, ...intoDir(dest, srcs).map((w) => ({ w, kind: 'write' })));
  } else if (ALL_ARGS.has(name)) targets.push(...plain.map((w) => ({ w, kind: 'write' })));
  else if (LAST_ARG.has(name)) {
    const t = rest.findIndex((a) => a === '-t' || a === '--target-directory' || /^-destination$/i.test(a));
    const dest = t >= 0 ? rest[t + 1] : (plain.length > 1 ? plain.at(-1) : null);
    if (dest) {
      const srcs = plain.filter((a) => a !== dest);
      targets.push({ w: dest, kind: 'write' }, ...intoDir(dest, srcs).map((w) => ({ w, kind: 'write' })));
    }
  } else if (name === 'sed' && rest.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) targets.push(...plain.map((w) => ({ w, kind: 'write' })));
  else if (name === 'dd') targets.push(...rest.filter((a) => a.startsWith('of=')).map((a) => ({ w: a.slice(3), kind: 'write' })));
  else if (INLINE_CODE.test(name) && rest.some((a) => inlineFlag(name, a))) code.push(...rest);
  else if (name === 'php' && !phpScript(rest).script && !rest.some((a) => PHP_NO_STDIN_CODE.test(a))) code.push(cmd);
  return { targets, code };
}

const NAME_TARGETS = [
  [/(^|[\\/])_lovushka[^\\/]*\.json$/i, 'trap'],
  [/qa[\\/]runs[\\/].*verdicts/i, 'verdicts'],
  [/qa[\\/]tochnost\.jsonl$/i, 'tochnost'],
  [/(^|[\\/])00-status\.md$/i, 'status'],
  [/(^|[\\/])\.git[\\/]hooks([\\/]|$)/i, 'githooks'],
];

const CODE_TARGETS = [
  [/_lovushka[^\s;&|"']*\.json/i, 'trap'],
  [/qa[\\/]runs[\\/][^\s;&|]*verdicts/i, 'verdicts'],
  [/qa[\\/]tochnost\.jsonl/i, 'tochnost'],
  [/(^|[\s"'=(<>/\\])00-status\.md\b/, 'status'],
  [/\.git[\\/]hooks[\\/]/, 'githooks'],
  [/(^|[\s"'=(])(\.\/|\.\\)?\.harness[\\/]/, 'harness'],
];
// в этих путях встроенный код блокируется, только если он пишет: прочитать project.yaml можно
const CODE_WRITE_TARGETS = [
  [/(^|[\s"'=(<>/\\])project\.yaml\b/, 'projectShell'],
  [/\.claude[\\/]settings(\.local)?\.json/, 'settings'],
  [/(^|[\s"'=(<>/\\])\.git[\\/]/, 'gitdir'],
];
const CODE_WRITES = /write|append|unlink|rename|remove|rmdir|rmtree|copy|truncate|put_contents|open\([^)]*['"][wax+]/i;

function targetHit(w, kind, here) {
  for (const abs of wordPaths(w, here)) {
    for (const loc of locate(abs)) {
      const hit = kind === 'remove' ? removeHit(loc.rel) : protectedWrite(loc.rel);
      if (hit) return hit === 'project' ? 'projectShell' : hit;
    }
    if (kind === 'remove') {
      // папка выше корня проекта уносит проект целиком
      const target = clean(abs);
      for (const r of roots) {
        const up = relative(target, r);
        if (up === '' || (!up.startsWith('..') && !/^[a-zA-Z]:/.test(up) && !up.startsWith('/'))) return 'root';
      }
    }
  }
  for (const [re, key] of NAME_TARGETS) if (re.test(w)) return key;
  if (/^(\.\/|\.\\)?\.harness([\\/]|$)/i.test(w)) return 'harness';
  if (/(^|[\\/])credentials|\.(pem|p12|keystore|jks)$/i.test(w)) return 'keys';
  return null;
}

for (const { seg, cwd: here } of plan) {
  const { targets, code } = writeTargets(seg, here);
  for (const { w, kind } of targets) {
    const key = targetHit(w, kind, here);
    if (key) block(`${MSG[key]}\nЗапрет тот же, что и на правку файла напрямую: обойти его сменой команды нельзя.`);
  }
  for (const c of code) {
    const key = CODE_TARGETS.find(([re]) => re.test(c))?.[1]
      ?? (CODE_WRITES.test(c) ? CODE_WRITE_TARGETS.find(([re]) => re.test(c))?.[1] : undefined);
    if (key) block(`${MSG[key]}\nЗапрет тот же, что и на правку файла напрямую: обойти его сменой команды нельзя.`);
  }
}

// PowerShell и .NET: [IO.File]::WriteAllText('путь', …), [IO.Directory]::Delete('путь', $true)
for (const m of cmd.matchAll(/\[(?:System\.)?IO\.(File|Directory)\]::(\w+)\s*\(([^)]*)\)/gi)) {
  const kind = /^(Delete|Move)/i.test(m[2]) ? 'remove' : (/^(Write|Append|Copy|Replace|Create|Open|SetAttributes|Encrypt)/i.test(m[2]) ? 'write' : null);
  if (!kind) continue;
  for (const lit of m[3].matchAll(/'([^']*)'|"([^"]*)"/g)) {
    const key = targetHit(lit[1] ?? lit[2], kind, cwd);
    if (key) block(`${MSG[key]}\nЗапрет тот же, что и на правку файла напрямую: обойти его сменой команды нельзя.`);
  }
}

process.exit(0);

// Доска 00-status.md как набор строк: разделы «## …», таблицы, шапка из project.yaml (docs/arch/board.md §2).
export const ICONS = { done: '✅', run: '▶', todo: '☐', wait: '⏸', stuck: '⛔', skip: '⏭', na: '➖' };
export const BOARD = '00-status.md';

export const splitLines = (text) => String(text).replace(/^﻿/, '').split(/\r?\n/);
export const joinLines = (lines) => `${lines.join('\n').replace(/\n+$/, '')}\n`;

export const cellText = (s) => String(s ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '/').trim();
export const makeRow = (cells) => `| ${cells.map(cellText).join(' | ')} |`;

export function rowCells(line) {
  const t = line.trim();
  if (!t.startsWith('|')) return null;
  return t.replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
}

/** Границы раздела: [индекс заголовка, индекс конца) ; null — нет раздела. */
export function sectionRange(lines, title) {
  const head = lines.findIndex((l) => l.trim() === `## ${title}` || l.trim().startsWith(`## ${title} `));
  if (head === -1) return null;
  let end = lines.findIndex((l, i) => i > head && /^##\s/.test(l));
  if (end === -1) end = lines.length;
  return [head, end];
}

/** Индекс строки таблицы раздела, у которой первая ячейка = key. */
export function findRow(lines, title, key) {
  const r = sectionRange(lines, title);
  if (!r) return -1;
  for (let i = r[0] + 1; i < r[1]; i += 1) {
    const cells = rowCells(lines[i]);
    if (cells && cells[0] === key) return i;
  }
  return -1;
}

/** Добавляет строку в конец таблицы раздела. */
export function appendRow(lines, title, cells) {
  const r = sectionRange(lines, title);
  if (!r) return false;
  let last = r[0];
  for (let i = r[0] + 1; i < r[1]; i += 1) if (lines[i].trim().startsWith('|')) last = i;
  lines.splice(last + 1, 0, makeRow(cells));
  return true;
}

/** Строки шагов основной таблицы: [{ index, step, title, status, proof }]. */
export function boardRows(lines) {
  const r = sectionRange(lines, 'Доска');
  if (!r) return [];
  const out = [];
  for (let i = r[0] + 1; i < r[1]; i += 1) {
    const c = rowCells(lines[i]);
    if (c && /^\d+\.\d+\S*$/.test(c[0])) out.push({ index: i, step: c[0], title: c[1] ?? '', status: c[2] ?? '', proof: c[3] ?? '' });
  }
  return out;
}

export function setRow(lines, row, status, proof) {
  lines[row.index] = makeRow([row.step, row.title, status, proof ?? '']);
}

/** Раздел «Передача» (перед «Доска»): items — строки «- …»; null — убрать раздел. */
export function setHandoff(lines, items) {
  const r = sectionRange(lines, 'Передача');
  if (r) lines.splice(r[0], r[1] - r[0]);
  if (!items) return;
  const at = sectionRange(lines, 'Доска')?.[0] ?? lines.length;
  lines.splice(at, 0, '## Передача', ...items.map((s) => `- ${s}`), '');
}

export function handoffText(lines) {
  const r = sectionRange(lines, 'Передача');
  return r ? lines.slice(r[0] + 1, r[1]).filter((l) => l.trim()).join('\n') : null;
}

const dash = (v) => (v === undefined || v === null || v === '' ? '—' : String(v));

/** Шапка доски — производная от project.yaml. */
export function headerLines(m, { version, updated }) {
  const fe = m.frontend ?? {};
  const ds = fe.design_system ? `${fe.design_system.id} ${fe.design_system.version}` : '—';
  const demo = m.hosting?.acceptance === 'server' ? dash(m.hosts?.test ?? m.hosts?.prod ?? 'сервер') : 'локально';
  return [
    `# ${dash(m.name)}`,
    '',
    `- **Объём:** ${dash(m.scope)}`,
    `- **Набор:** ${dash(m.kit)}`,
    `- **Стек:** ${dash(m.backend?.language)} · frontend ${dash(fe.kind)}`,
    `- **Дизайн-система:** ${ds}`,
    `- **Поверхность дизайна:** ${dash(m.design?.surface)}`,
    `- **Репозиторий:** ${dash(m.repo)}`,
    `- **Демо:** ${demo}`,
    `- **Версия харнесса:** ${dash(version)}`,
    `- **Обновлено:** ${updated}`,
    '',
  ];
}

export function headerValue(lines, label) {
  const re = new RegExp(`^- \\*\\*${label}:\\*\\*\\s*(.*)$`);
  for (const l of lines) {
    const m = re.exec(l.trim());
    if (m) return m[1].trim();
    if (/^##\s/.test(l)) break;
  }
  return null;
}

/** Заменяет всё до первого раздела «## » новой шапкой. */
export function replaceHeader(lines, header) {
  const first = lines.findIndex((l) => /^##\s/.test(l));
  lines.splice(0, first === -1 ? lines.length : first, ...header);
}

// ---- фаза 4: строки 4.1–4.7 общие на все задачи (board.md §7) ----------------

export const PHASE4 = ['4.1', '4.2', '4.3', '4.4', '4.5', '4.6', '4.7'];
export const isPhase4 = (s) => /^4\./.test(s);
const OWNER_RE = /^задача (\S+?)(?::\s*|$)/;

/** Номер задачи, за которой числится строка фазы 4 (префикс «задача N: …» в «Чем закрыт»). */
export const ownerOf = (proof) => OWNER_RE.exec(String(proof ?? ''))?.[1] ?? null;
export const stripOwner = (proof) => String(proof ?? '').replace(OWNER_RE, '');
export const withOwner = (task, proof) => `задача ${task}${proof ? `: ${proof}` : ''}`;

/** Строки таблицы «Задачи фазы 4»: [{ n, what, status }]. */
export function taskRows(lines) {
  const r = sectionRange(lines, 'Задачи фазы 4');
  if (!r) return [];
  return lines.slice(r[0] + 1, r[1]).map(rowCells).filter((c) => c && /^\d+$/.test(c[0]))
    .map((c) => ({ n: c[0], what: c[1] ?? '', status: c[3] ?? '' }));
}

/** Задача закрыта: «✅» (4.6) или «✅ 4.7» (PR), либо «➖ вошла в N». */
export const taskClosed = (status) => /^✅(\s*4\.7)?\s*$/.test(String(status).trim()) || /^➖/.test(String(status).trim());

const stepNum = (s) => {
  const m = /^(\d+)\.(\d+)/.exec(s);
  return m ? Number(m[1]) + Number(m[2]) / 100 : 0;
};

// круг исправлений 5.4: строка ⏸ с «круг K» в «Чем закрыт», пока задачи круга и перепроверка не прошли (06-qa §4)
export const ROUND_RE = /круг\s*(\d+)/;
export const RECHECK_MARK = 'перепроверка начата';

/** Шаг перепроверки круга 5.4: 5.3, если QA через экран закрыт (✅), иначе 5.1. */
export const recheckStep = (rows) => (rows.find((r) => r.step === '5.3')?.status === ICONS.done ? '5.3' : '5.1');

/**
 * Следующий шаг, когда идущего нет: первая строка ☐/⏸/⛔; но пока в таблице задач есть незакрытая
 * задача, а обычный следующий шаг уже за фазой 4, — 4.1 этой задачи. Круг 5.4 открыт (⏸ «круг K»),
 * задачи закрыты — перепроверка (5.3, без QA через экран — 5.1), после неё — закрытие круга 5.4.
 */
export function nextStep(lines, statuses = [ICONS.todo, ICONS.wait, ICONS.stuck]) {
  const rows = boardRows(lines);
  const next = rows.find((r) => statuses.includes(r.status)) ?? null;
  const open = taskRows(lines).find((t) => !taskClosed(t.status));
  if (open && (!next || stepNum(next.step) >= 5)) {
    const row = rows.find((r) => r.step === '4.1');
    return { step: '4.1', title: row?.title ?? 'Красные тесты', status: row?.status ?? ICONS.todo, task: open.n, taskWhat: open.what };
  }
  const round = rows.find((r) => r.step === '5.4' && r.status === ICONS.wait && ROUND_RE.test(r.proof));
  if (round && (!next || stepNum(next.step) >= stepNum('5.4'))) {
    const k = ROUND_RE.exec(round.proof)[1];
    if (round.proof.includes(RECHECK_MARK)) return { step: '5.4', title: round.title, status: round.status, round: k, closeRound: true };
    const re = rows.find((r) => r.step === recheckStep(rows));
    if (re) return { step: re.step, title: re.title, status: re.status, round: k, recheck: true };
  }
  return next;
}

export function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function shortDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}`;
}

// trace.json → TRACE.md: таблица происхождения файлов. Порядок строк детерминирован.
const MODES = { new: 'новый', adapted: 'переработан', 'as-is': 'без изменений' };

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|');

export function renderTraceMd(trace) {
  const files = Object.keys(trace?.files ?? {}).sort();
  const counts = {};
  for (const f of files) {
    const m = trace.files[f].mode ?? '?';
    counts[m] = (counts[m] ?? 0) + 1;
  }
  const out = [
    '# Происхождение файлов',
    '',
    'Файл собран из `trace.json` скриптом `scripts/dev/trace-check.mjs --write`; руками не правится.',
    '',
    `Версия: ${trace?.version ?? '—'}. Файлов: ${files.length}.`,
    '',
    '| Режим | Файлов |',
    '|---|---|',
    ...Object.keys(counts).sort().map((m) => `| ${MODES[m] ?? m} | ${counts[m]} |`),
    '',
    '| Файл | Режим | Источник |',
    '|---|---|---|',
    ...files.map((f) => {
      const e = trace.files[f];
      const from = Array.isArray(e.from) ? e.from.join(', ') : e.from;
      return `| \`${cell(f)}\` | ${MODES[e.mode] ?? cell(e.mode)} | ${from ? cell(from) : '—'} |`;
    }),
  ];
  const dropped = Object.keys(trace?.dropped ?? {}).sort();
  if (dropped.length) {
    out.push('', '## Не перенесено', '', '| Источник | Причина |', '|---|---|');
    for (const d of dropped) out.push(`| ${cell(d)} | ${cell(trace.dropped[d])} |`);
  }
  return `${out.join('\n')}\n`;
}

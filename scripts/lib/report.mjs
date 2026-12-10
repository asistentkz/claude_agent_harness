// Отчёт проверки: ошибки, предупреждения, заметки; печать и код возврата.
const COLOR = process.env.NO_COLOR
  ? {}
  : { red: '\x1b[31m', yellow: '\x1b[33m', green: '\x1b[32m', dim: '\x1b[2m', off: '\x1b[0m' };

export const paint = (k, s) => `${COLOR[k] ?? ''}${s}${COLOR[k] ? COLOR.off : ''}`;

export class Report {
  constructor(title) {
    this.title = title;
    this.errors = [];
    this.warnings = [];
    this.notes = [];
  }

  /** rule — id правила из schema/RULES.md. */
  error(message, { where, rule, hint } = {}) {
    this.errors.push({ message, where, rule, hint });
  }

  warn(message, { where, rule, hint } = {}) {
    this.warnings.push({ message, where, rule, hint });
  }

  note(message) {
    this.notes.push(message);
  }

  get ok() {
    return this.errors.length === 0;
  }

  print(out = console.log) {
    const fmt = (item, mark, color) => {
      let s = `  ${paint(color, mark)} ${item.message}`;
      if (item.where) s += `\n      ${paint('dim', item.where)}`;
      if (item.rule) s += `\n      ${paint('dim', `правило: schema/RULES.md#${item.rule}`)}`;
      if (item.hint) s += `\n      ${paint('dim', `что делать: ${item.hint}`)}`;
      return s;
    };
    out(`\n${this.title}`);
    for (const n of this.notes) out(`  ${paint('dim', n)}`);
    for (const w of this.warnings) out(fmt(w, '!', 'yellow'));
    for (const e of this.errors) out(fmt(e, 'x', 'red'));
    if (this.ok && this.warnings.length === 0) out(`  ${paint('green', 'v')} без замечаний`);
    else if (this.ok) out(`  ${paint('green', 'v')} ошибок нет, предупреждений: ${this.warnings.length}`);
    else out(`  ${paint('red', `ошибок: ${this.errors.length}`)}`);
    return this.ok;
  }
}

/** Последняя строка и код возврата. Вердикт скрипта агент не пересматривает. */
export function finish(ok, extra = '') {
  console.log('');
  if (ok) {
    console.log(paint('green', `ЗЕЛЁНЫЙ${extra ? ` — ${extra}` : ''}`));
    process.exit(0);
  }
  console.log(paint('red', 'КРАСНЫЙ — исправь перечисленное, вердикт не оспаривается'));
  process.exit(1);
}

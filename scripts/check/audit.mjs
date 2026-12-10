// Аудит зависимостей: исключения security-exceptions.yaml и вердикт по находкам (stack-adapter.md §3.2–3.3).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const EXCEPTIONS_FILE = 'security-exceptions.yaml';
export const MAX_DAYS = 30;
const DAY = 86_400_000;

function toDate(v) {
  if (v instanceof Date) return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? '').trim());
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
}

/** Читает исключения; problems — красные строки про сами исключения. */
export async function loadExceptions(root, now = new Date()) {
  const file = join(root, EXCEPTIONS_FILE);
  if (!existsSync(file)) return { valid: [], problems: [] };
  const { parse } = await import('yaml');
  let list;
  try {
    list = parse(readFileSync(file, 'utf8')) ?? [];
  } catch (e) {
    return { valid: [], problems: [`${EXCEPTIONS_FILE} не читается как YAML: ${String(e.message).split('\n')[0]}`] };
  }
  if (!Array.isArray(list)) return { valid: [], problems: [`${EXCEPTIONS_FILE}: ожидался список исключений`] };
  const today = toDate(now.toISOString().slice(0, 10));
  const valid = [];
  const problems = [];
  for (const [i, e] of list.entries()) {
    const label = `исключение ${e?.id ?? `№${i + 1}`}${e?.package ? ` (${e.package})` : ''}`;
    const missing = ['id', 'package', 'reason', 'owner'].filter((k) => !String(e?.[k] ?? '').trim());
    if (missing.length) {
      problems.push(`${label}: не заполнено ${missing.join(', ')} — исключение без причины и ответственного не принимается`);
      continue;
    }
    const added = toDate(e.added);
    const expires = toDate(e.expires);
    if (!added || !expires) {
      problems.push(`${label}: даты added и expires — в виде ГГГГ-ММ-ДД`);
      continue;
    }
    if (added > today) {
      problems.push(`${label}: дата added (${String(e.added).slice(0, 10)}) в будущем — так срок исключения растягивается; ставь дату оформления`);
      continue;
    }
    const days = Math.round((expires - added) / DAY);
    if (days > MAX_DAYS) {
      problems.push(`${label}: срок ${days} дней — исключение больше ${MAX_DAYS} дней не допускается`);
      continue;
    }
    if (expires < today) {
      problems.push(`${label}: исключение просрочено (${String(e.expires).slice(0, 10)}) — решай заново: обнови пакет или оформи новое`);
      continue;
    }
    valid.push(e);
  }
  return { valid, problems };
}

/**
 * Вердикт аудита: [{status, message}].
 * result — AuditResult адаптера; delivery — поставка требует аудит с сетью.
 */
export async function judgeAudit(result, { root, now = new Date(), delivery = false }) {
  if (result.network === false) {
    return [delivery
      ? { status: 'red', message: 'не проверено (нет сети) — поставка требует аудит с сетью' }
      : { status: 'warn', message: 'не проверено (нет сети)' }];
  }
  if (result.failed) return [{ status: 'red', message: 'аудит не выполнился — смотри вывод' }];
  const { valid, problems } = await loadExceptions(root, now);
  const out = problems.map((message) => ({ status: 'red', message }));
  let excused = 0;
  for (const f of result.findings ?? []) {
    const ex = valid.find((e) => e.id === f.id && (!e.package || e.package === f.package));
    if (ex) {
      excused += 1;
      continue;
    }
    if (f.stdlib && f.fixed) {
      out.push({ status: 'red', message: `уязвимость ${f.id} в стандартной библиотеке (${f.package}): обнови Go до ${String(f.fixed).replace(/^v/, '')} — новая версия Go или строка toolchain в go.mod` });
      continue;
    }
    out.push(f.fixed
      ? { status: 'red', message: `уязвимость ${f.id}: обнови ${f.package} до ${f.fixed}` }
      : { status: 'red', message: `уязвимость ${f.id} в ${f.package}: исправления нет — реши с человеком; временное исключение в ${EXCEPTIONS_FILE} (до ${MAX_DAYS} дней)` });
  }
  if (!out.length) {
    out.push({ status: 'ok', message: excused ? `уязвимостей нет вне исключений (по исключениям: ${excused})` : 'уязвимостей не найдено' });
  }
  return out;
}

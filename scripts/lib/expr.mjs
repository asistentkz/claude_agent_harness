// Условия над project.yaml: required_when в artifacts.json, applies_when в rules-index.json.
// Грамматика: always | optional | терм (&& терм)* (|| ...)*; терм: path, !path, path == v, path != v, len(path) > N.
import { getPath } from './project.mjs';

function term(t, m) {
  const s = t.trim();
  if (s === 'always' || s === 'true') return true;
  if (s === 'optional' || s === 'never' || s === 'false') return false;
  let x = /^len\(([\w.]+)\)\s*(>=|<=|==|>|<)\s*(\d+)$/.exec(s);
  if (x) {
    const v = getPath(m, x[1]);
    const n = Array.isArray(v) || typeof v === 'string' ? v.length : 0;
    const k = Number(x[3]);
    return { '>': n > k, '<': n < k, '>=': n >= k, '<=': n <= k, '==': n === k }[x[2]];
  }
  x = /^([\w.]+)\s*(==|!=)\s*(.+)$/.exec(s);
  if (x) {
    const v = getPath(m, x[1]);
    const eq = String(v ?? '') === x[3].trim().replace(/^["']|["']$/g, '');
    return x[2] === '==' ? eq : !eq;
  }
  x = /^!\s*([\w.]+)$/.exec(s);
  if (x) return !getPath(m, x[1]);
  if (/^[\w.]+$/.test(s)) return Boolean(getPath(m, s));
  throw new Error(`непонятное условие: «${s}»`);
}

/** Истинно ли условие для манифеста. */
export function evaluate(expr, manifest = {}) {
  if (expr === undefined || expr === null || expr === '') return true;
  return String(expr)
    .split('||')
    .some((alt) => alt.split('&&').every((t) => term(t, manifest)));
}

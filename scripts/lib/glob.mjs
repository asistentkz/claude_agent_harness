// Маски вида `**/testdata/**`, `vendor/**`, `*.golden` для путей с /.
const cache = new Map();

export function globToRegExp(glob) {
  if (cache.has(glob)) return cache.get(glob);
  let re = '';
  let i = 0;
  const g = glob.endsWith('/') ? `${glob}**` : glob;
  while (i < g.length) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        const slash = g[i + 2] === '/';
        re += slash ? '(?:.*/)?' : '.*';
        i += slash ? 3 : 2;
        continue;
      }
      re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    i += 1;
  }
  const out = new RegExp(`^${re}$`);
  cache.set(glob, out);
  return out;
}

/** Путь совпадает с маской; маска без / сравнивается и с именем файла. */
export function matchGlob(path, glob) {
  const p = path.split('\\').join('/');
  if (globToRegExp(glob).test(p)) return true;
  if (!glob.includes('/')) return globToRegExp(glob).test(p.split('/').pop());
  return false;
}

export const matchAny = (path, globs = []) => globs.some((g) => matchGlob(path, g));

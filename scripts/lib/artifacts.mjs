// schema/artifacts.json: пути артефактов проекта и их связь с шагами доски.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { evaluate } from './expr.mjs';
import { harnessFile, readJson } from './project.mjs';
import { globToRegExp } from './glob.mjs';

let cached = null;

export function getArtifacts() {
  cached ??= readJson(harnessFile('schema', 'artifacts.json'));
  return cached;
}

export function artifactPath(key) {
  return getArtifacts()[key]?.path ?? null;
}

/** Артефакты шага, обязательные для этого манифеста. */
export function artifactsForStep(step, manifest = {}) {
  return Object.entries(getArtifacts())
    .filter(([, a]) => a.path && (a.steps ?? []).includes(step) && evaluate(a.required_when, manifest))
    .map(([key, a]) => ({ key, ...a }));
}

/** Есть ли артефакт на диске (file/dir — путь, glob — хотя бы одно совпадение). */
export function artifactExists(root, a) {
  if (!a.path) return true;
  if (a.kind !== 'glob') return existsSync(join(root, ...a.path.replace(/\/$/, '').split('/')));
  const parts = a.path.split('/');
  const dir = join(root, ...parts.slice(0, -1));
  if (!existsSync(dir)) return false;
  const re = globToRegExp(parts.at(-1));
  return readdirSync(dir).some((n) => re.test(n));
}

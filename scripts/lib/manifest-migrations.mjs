// Цепочка миграций project.yaml: MIGRATIONS[n] переводит манифест версии n в n+1 (чистая функция).
// Версия 1 — первая, миграций пока нет.
export const MIGRATIONS = {};

export function migrate(manifest, target) {
  let m = structuredClone(manifest);
  for (let v = m.schema_version; v < target; v += 1) {
    const step = MIGRATIONS[v];
    if (!step) throw new Error(`нет миграции с версии ${v}`);
    m = { ...step(m), schema_version: v + 1 };
  }
  return m;
}

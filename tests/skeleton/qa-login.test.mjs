// Вход драйвером QA через Chrome (qa/login.mjs + qa/driver.mjs) против каркаса каждого стека из реестра:
// миграции, тестовый пользователь командой run.qaUser, сервер run.serve — и форма входа по меткам data-qa.
// Нужны рантайм стека, база (AH_TEST_PG_URL) и Chrome; чего-то нет — «не проверено» (AH_REQUIRE_STACK / AH_REQUIRE_DB — провал, и для Chrome тоже).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REQUIRED_STACKS, importRepo, loadYaml, stackReady } from '../helpers.mjs';
import { DB_REQUIRED, TEMPLATES_YAML, dbReady, freshDb, generatedEnv, installDeps, loadStacks, projectFrom, runCmd, runtimeLack, startServer, yamlFor } from './lib.mjs';

const LONG = 20 * 60_000;
const STACKS = await loadStacks();
const { checkQaChrome } = await importRepo('scripts/doctor.mjs');

let chrome = null;
/** Chrome для QA; при AH_REQUIRE_DB=1 или стеке из AH_REQUIRE_STACK его отсутствие или незапуск — провал, а не пропуск. */
async function chromeReady(t, id) {
  chrome ??= await checkQaChrome();
  if (chrome.ok) return true;
  if (DB_REQUIRED || REQUIRED_STACKS.includes(id)) assert.fail(`Chrome для QA обязателен (AH_REQUIRE_DB / AH_REQUIRE_STACK), но не запустился: ${chrome.why}`);
  t.skip(`не проверено: нет Chrome для QA (${chrome.why})`);
  return false;
}

for (const stack of STACKS) {
  test(`[${stack.id}] вход QA-пользователя драйвером через Chrome`, { timeout: LONG }, async (t) => {
    if (!stackReady(t, stack.id, runtimeLack(stack))) return;
    if (!dbReady(t)) return;
    if (!(await chromeReady(t, stack.id))) return;
    const yaml = yamlFor(stack.id, TEMPLATES_YAML);
    const manifest = loadYaml().parse(yaml);
    const dir = projectFrom(t, stack, yaml);
    const a = stack.adapter;
    installDeps(dir, a);
    const env = { DATABASE_URL: freshDb(t, `qa_${stack.id}`), ...generatedEnv(a) };
    for (const c of [a.run.migrate.up, a.run.qaUser]) {
      const r = runCmd(dir, a, c, { APP_ENV: 'dev', ...env });
      assert.equal(r.code, 0, `${c.cmd} ${(c.args ?? []).join(' ')}:\n${r.out.slice(-2000)}`);
    }
    const srv = await startServer(t, dir, a, { env });
    const { otkryt } = await importRepo('scripts/qa/driver.mjs');
    const { voyti } = await importRepo('scripts/qa/login.mjs');
    const drv = await otkryt({ host: srv.base });
    try {
      const r = await voyti(drv, { root: dir, manifest });
      assert.deepEqual(r, { ok: true }, JSON.stringify(r));
      assert.ok(await drv.estMetka('screen_home'), 'после входа нет главной (data-qa="screen_home")');
    } finally {
      await drv.zakryt();
      srv.stop(); // до удаления каталога проекта: на Windows каталог работающего процесса не удаляется
    }
  });
}

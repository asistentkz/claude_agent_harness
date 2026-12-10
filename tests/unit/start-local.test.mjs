// qa/start-local: база QA (QA_DATABASE_URL от init-env) для миграций и запуска; окружение сильнее .env.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importRepo, makeProject, writeFiles } from '../helpers.mjs';

const { envValue, qaDbEnv } = await importRepo('scripts/qa/start-local.mjs');

test('qaDbEnv: QA_DATABASE_URL из .env становится DATABASE_URL запуска', (t) => {
  const dir = makeProject(t);
  writeFiles(dir, { '.env': '# init-env\nDATABASE_URL=postgres://dev\nexport QA_DATABASE_URL="postgres://qa"\n' });
  const saved = process.env.QA_DATABASE_URL;
  delete process.env.QA_DATABASE_URL;
  t.after(() => { if (saved !== undefined) process.env.QA_DATABASE_URL = saved; });
  assert.deepEqual(qaDbEnv(dir), { DATABASE_URL: 'postgres://qa' });
});

test('qaDbEnv: нет QA_DATABASE_URL — окружение не меняется (база из .env)', (t) => {
  const dir = makeProject(t);
  writeFiles(dir, { '.env': 'DATABASE_URL=postgres://dev\n' });
  const saved = process.env.QA_DATABASE_URL;
  delete process.env.QA_DATABASE_URL;
  t.after(() => { if (saved !== undefined) process.env.QA_DATABASE_URL = saved; });
  assert.deepEqual(qaDbEnv(dir), {});
});

test('envValue: переменная окружения процесса сильнее .env', (t) => {
  const dir = makeProject(t);
  writeFiles(dir, { '.env': 'QA_DATABASE_URL=postgres://file\n' });
  const saved = process.env.QA_DATABASE_URL;
  process.env.QA_DATABASE_URL = 'postgres://process';
  t.after(() => { if (saved === undefined) delete process.env.QA_DATABASE_URL; else process.env.QA_DATABASE_URL = saved; });
  assert.equal(envValue(dir, 'QA_DATABASE_URL'), 'postgres://process');
});

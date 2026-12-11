// Адаптер python.mjs: поля контракта v2, команды через «uv run --no-sync», парность тестов, doctor uv → python,
// фасет jinja, CI по SHA; статическая сверка каркаса templates/backend-python с каркасом Go (DDL, переменные).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, importRepo } from '../helpers.mjs';

const py = (await importRepo('scripts/stacks/python.mjs')).default;
const { checkAdapter, adaptersFor } = await importRepo('scripts/stacks/index.mjs');
const shared = await importRepo('scripts/stacks/shared.mjs');
const TPL = path.join(ROOT, 'templates', 'backend-python');
const GO = path.join(ROOT, 'templates', 'backend-go');

test('python.mjs: checkAdapter → [], бэкенд в backend/, признак pyproject.toml, lock uv.lock', () => {
  assert.deepEqual(checkAdapter(py), []);
  assert.equal(py.kind, 'backend');
  assert.equal(py.root, 'backend');
  assert.deepEqual(py.detect, ['pyproject.toml']);
  assert.deepEqual(py.lock, ['uv.lock']);
  assert.ok(py.notCounted.includes('uv.lock'));
});

test('шаги: deps uv sync --locked; остальное — uv run --no-sync по SPEC', () => {
  const show = (c) => [c.cmd, ...(c.args ?? [])].join(' ');
  assert.deepEqual(py.steps.deps.map(show), ['uv sync --locked']);
  assert.equal(show(py.steps.format), 'uv run --no-sync ruff format --check .');
  assert.deepEqual(py.steps.lint.map(show), ['uv run --no-sync ruff check .']);
  assert.equal(show(py.steps.types), 'uv run --no-sync mypy app tests');
  assert.equal(show(py.steps.test), 'uv run --no-sync pytest -q');
  assert.equal(show(py.steps.build), 'uv run --no-sync python -m compileall -q app migrations');
  assert.equal(show(py.steps.audit), 'uv run --no-sync pip-audit --format json --progress-spinner off');
  assert.equal(py.steps.audit.network, true);
  assert.equal(typeof py.steps.audit.parse, 'function');
  assert.equal(show(py.steps.e2e), 'uv run --no-sync pytest -q e2e');
  assert.equal(show(py.run.fmt), 'uv run --no-sync ruff format .');
});

test('run: serve несёт LISTEN_ADDR/INTERNAL_ADDR, ready на служебном 9090, служебные команды через python -m app', () => {
  const c = py.run.serve({ host: '127.0.0.1', port: 18080, adminPort: 19090 });
  assert.deepEqual(c.args, ['run', '--no-sync', 'python', '-m', 'app', 'serve']);
  assert.deepEqual(c.env, { LISTEN_ADDR: '127.0.0.1:18080', INTERNAL_ADDR: '127.0.0.1:19090' });
  assert.equal(py.run.serve({ host: '127.0.0.1', port: 1, adminPort: null }).env.INTERNAL_ADDR, undefined);
  assert.deepEqual(py.run.ready, { path: '/readyz', on: 'admin' });
  assert.equal(py.run.health.path, '/healthz');
  assert.equal(py.run.port, 8080);
  assert.equal(py.run.adminPort, 9090);
  assert.deepEqual(py.run.migrate.down.args.slice(-2), ['migrate', 'down']);
  assert.deepEqual(py.run.qaUser.args.slice(-2), ['user', 'create-qa']);
  assert.deepEqual(py.run.adminFirst('anna').args.slice(-4), ['admin', 'first', '--login', 'anna']);
});

test('env: те же имена, что у Go; generated — DATABASE_URL и SESSION_SECRET', async () => {
  const go = (await importRepo('scripts/stacks/go.mjs')).default;
  assert.deepEqual(py.env.defaults, go.env.defaults);
  assert.deepEqual(py.env.generated, ['DATABASE_URL', 'SESSION_SECRET']);
  assert.deepEqual(py.envValues, go.envValues);
});

test('парность: app/x.py → tests/test_x.py, вложенные пакеты зеркалом, миграции → tests/test_migrations.py', () => {
  assert.deepEqual(py.tests.candidates('app/cli.py'), ['tests/test_cli.py']);
  assert.deepEqual(py.tests.candidates('app/auth/service.py'), ['tests/auth/test_service.py']);
  assert.deepEqual(py.tests.candidates('migrations/versions/20260101000000_auth.py'), ['tests/test_migrations.py']);
  assert.deepEqual(py.tests.candidates('app/__init__.py'), []);
  assert.deepEqual(py.tests.candidates('app/__main__.py'), []);
  for (const f of ['tests/test_cli.py', 'tests/auth/test_service.py', 'tests/conftest.py', 'e2e/test_smoke.py', 'x/y_test.py']) {
    assert.equal(py.tests.isTest(f), true, f);
  }
  assert.equal(py.tests.isTest('app/testing.py'), false);
  assert.ok(py.tests.data.includes('tests/'));
});

test('парные тесты каркаса на месте для каждого модуля app/ и миграций', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const code = walk(path.join(TPL, 'app')).concat(walk(path.join(TPL, 'migrations')))
    .map((f) => path.relative(TPL, f).split(path.sep).join('/')).filter((f) => f.endsWith('.py'));
  for (const f of code) {
    for (const c of py.tests.candidates(f)) assert.ok(fs.existsSync(path.join(TPL, ...c.split('/'))), `${f}: нет ${c}`);
  }
});

test('doctor: uv (min 0.13; Linux — свой установщик через {scripts}, без curl | sh) → python (probe, needs uv) → psql', () => {
  const [uv, python, psql] = py.doctor;
  assert.equal(uv.id, 'uv');
  assert.deepEqual(uv.cmd, ['uv', '--version']);
  assert.equal(uv.min, '0.13');
  assert.deepEqual(uv.install.windows, ['winget install --id astral-sh.uv -e --source winget --accept-source-agreements --accept-package-agreements']);
  assert.deepEqual(uv.install.mac, ['brew install uv']);
  assert.deepEqual(uv.install.linux, ['node "{scripts}/setup/uv-install.mjs"']);
  for (const c of Object.values(uv.install).flat()) assert.doesNotMatch(c, /curl|\| *sh/);
  assert.equal(python.id, 'python');
  assert.deepEqual(python.cmd, ['uv', 'python', 'find', '3.14']);
  assert.equal(python.check, 'probe');
  assert.equal(python.needs, 'uv');
  for (const os of ['windows', 'mac', 'linux']) assert.deepEqual(python.install[os], ['uv python install 3.14']);
  assert.deepEqual(psql, shared.psql);
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'setup', 'uv-install.mjs')));
});

test('разрешения: только инструменты проекта через uv run --no-sync и uv sync --locked; без uv add и произвольных программ', () => {
  assert.deepEqual(py.permissions, [
    'Bash(uv run --no-sync ruff:*)', 'Bash(uv run --no-sync mypy:*)', 'Bash(uv run --no-sync pytest:*)',
    'Bash(uv run --no-sync pip-audit:*)', 'Bash(uv run --no-sync python -m app:*)', 'Bash(uv run --no-sync python -m compileall:*)',
    'Bash(uv sync --locked)',
  ]);
  for (const p of py.permissions) assert.doesNotMatch(p, /^Bash\(uv (run|sync):\*\)$/, p);
});

test('secretScanSkip: запасной поиск секретов пропускает только окружение и кеши, не код', () => {
  assert.deepEqual(py.secretScanSkip, ['.venv/**', '**/__pycache__/**', '.ruff_cache/**', '.mypy_cache/**', '.pytest_cache/**']);
});

test('gitignore: .venv и кеши инструментов, .env и secrets/', () => {
  for (const g of ['backend/.venv/', 'backend/**/__pycache__/', 'backend/.mypy_cache/', 'backend/.ruff_cache/', 'backend/.pytest_cache/', '.env', 'secrets/']) {
    assert.ok(py.gitignore.includes(g), g);
  }
});

test('CI: astral-sh/setup-uv по SHA v10.4.2, сервис postgres из shared', () => {
  assert.equal(py.ci.setup[0].uses, 'astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951');
  assert.equal(py.ci.setup[0].with.version, '0.13.14');
  assert.deepEqual(py.ci.services, shared.postgresService);
});

test('фасет templates: Jinja в web/templates, adaptersFor собирает [python, templates]', async () => {
  assert.equal(py.facets.templates.ui.syntax, 'jinja');
  assert.equal(py.facets.templates.ui.pages, 'web/templates/**/*.html');
  const list = await adaptersFor({ backend: { language: 'python' }, frontend: { kind: 'templates' } });
  assert.deepEqual(list.map((a) => a.id), ['python', 'templates']);
  assert.equal(list[1].ui.syntax, 'jinja');
});

// ---- статическая сверка каркаса с Go -----------------------------------------------

test('каркас: версии в pyproject.toml закреплены точно (==), Python 3.14, uv.lock есть', () => {
  const pyproject = fs.readFileSync(path.join(TPL, 'pyproject.toml'), 'utf8');
  for (const dep of ['fastapi', 'uvicorn', 'sqlalchemy', 'alembic', 'psycopg[binary]', 'argon2-cffi', 'jinja2', 'python-multipart', 'ruff', 'mypy', 'pytest', 'httpx', 'pip-audit']) {
    assert.match(pyproject, new RegExp(`"${dep.replace(/[[\]]/g, '\\$&')}==\\d`), dep);
  }
  for (const banned of ['pydantic-settings', 'structlog', 'prometheus-client', 'slowapi', 'typer']) assert.doesNotMatch(pyproject, new RegExp(`"${banned}`));
  assert.equal(fs.readFileSync(path.join(TPL, '.python-version'), 'utf8').trim(), '3.14');
  assert.ok(fs.existsSync(path.join(TPL, 'uv.lock')));
});

test('каркас: миграция входа повторяет DDL Go (каждый CREATE — дословно)', () => {
  const up = fs.readFileSync(path.join(GO, 'migrations', '20260101000000_auth.sql'), 'utf8').replace(/\r\n/g, '\n').split('-- +goose Up')[1].split('-- +goose Down')[0];
  const ours = fs.readFileSync(path.join(TPL, 'migrations', 'versions', '20260101000000_auth.py'), 'utf8').replace(/\r\n/g, '\n').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  const statements = up.split(';').map((s) => s.split(/\r?\n/).filter((l) => !l.trim().startsWith('--')).join('\n').trim()).filter((s) => /CREATE/.test(s));
  assert.ok(statements.length >= 8);
  for (const s of statements) assert.ok(ours.includes(s), s.split('\n')[0]);
  for (const t of ['auth_tokens', 'login_attempts', 'sessions', 'users']) assert.match(ours, new RegExp(`DROP TABLE ${t};`));
});

test('каркас: Dockerfile — python:3.14-slim, uv по digest, не root', () => {
  const d = fs.readFileSync(path.join(TPL, 'Dockerfile'), 'utf8');
  assert.match(d, /^FROM python:3\.14-slim/m);
  const froms = [...d.matchAll(/^FROM (python:\S+)/gm)].map((m) => m[1]);
  assert.equal(froms.length, 2, 'сборка и итоговый образ');
  for (const f of froms) assert.match(f, /^python:3\.14-slim@sha256:[0-9a-f]{64}$/, `образ Python не закреплён по digest: ${f}`);
  assert.match(d, /^FROM ghcr\.io\/astral-sh\/uv:[\d.]+@sha256:[0-9a-f]{64} AS uv$/m);
  assert.match(d, /^USER 10001$/m);
  assert.match(d, /uv sync --locked --no-dev/);
});

test('каркас: README — таблица «что есть и какую ошибку закрывает»', () => {
  const r = fs.readFileSync(path.join(TPL, 'README.md'), 'utf8');
  assert.match(r, /\| Где \| Что \| Какую ошибку закрывает \|/);
});

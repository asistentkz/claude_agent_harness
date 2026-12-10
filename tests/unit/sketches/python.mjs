// Набросок адаптера 0.2 (stack-adapter.md §6.1): проверка вместимости контракта, не поставляется.
const parsePipAudit = (out) => ({ network: !/ConnectionError|Name or service not known/.test(out), findings: [] });

export default {
  id: 'python', kind: 'backend', root: 'backend',
  detect: ['pyproject.toml'],
  code: { ext: ['.py'], skip: ['.venv/**', 'migrations/versions/**'] },
  tests: {
    isTest: (f) => /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(f),
    candidates: (f) => [f.replace(/([^/]+)\.py$/, 'tests/test_$1.py')],
    data: ['tests/data/'],
  },
  lock: ['uv.lock'], notCounted: ['uv.lock', 'migrations/versions/**'],
  steps: {
    format: { cmd: 'uv', args: ['run', 'ruff', 'format', '--check', '.'] },
    lint: [{ cmd: 'uv', args: ['run', 'ruff', 'check', '.'] }],
    types: { cmd: 'uv', args: ['run', 'mypy', '.'] },
    test: { cmd: 'uv', args: ['run', 'pytest', '-q'], ci: { cmd: 'uv', args: ['run', 'pytest', '-q', '-p', 'no:cacheprovider'] } },
    build: { cmd: 'docker', args: ['build', '-t', 'app', '.'] },
    audit: { cmd: 'uv', args: ['run', 'pip-audit'], network: true, parse: parsePipAudit },
  },
  run: {
    dev: { cmd: 'uv', args: ['run', 'fastapi', 'dev'] },
    migrate: {
      up: { cmd: 'uv', args: ['run', 'alembic', 'upgrade', 'head'] },
      down: { cmd: 'uv', args: ['run', 'alembic', 'downgrade', '-1'] },
      status: { cmd: 'uv', args: ['run', 'alembic', 'current'] },
    },
    health: { path: '/healthz' }, port: 8000,
  },
  env: { defaults: { APP_ENV: 'dev', PORT: '8000' }, generated: ['DATABASE_URL', 'SESSION_SECRET'] },
  permissions: ['Bash(uv run pytest:*)', 'Bash(uv run ruff:*)'],
  doctor: [{ id: 'uv', cmd: ['uv', '--version'], install: { windows: ['winget install --id astral-sh.uv -e'], mac: ['brew install uv'], linux: ['curl -LsSf https://astral.sh/uv/install.sh | sh'] } }],
  gitignore: ['.venv/', '.env', 'secrets/'],
};

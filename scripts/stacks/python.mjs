// Адаптер Python: FastAPI, SQLAlchemy, Alembic, Jinja2, uv. Каркас templates/backend-python → backend/ проекта.
// docs/arch/stack-adapter.md §1–§2. Все команды — через uv: «uv run --no-sync» берёт окружение, которое поставил
// шаг deps (uv sync --locked) ровно по uv.lock, и ничего не докачивает молча.
import { postgresService, psql } from './shared.mjs';

const UV = (...args) => ({ cmd: 'uv', args: ['run', '--no-sync', ...args] });
const APP = (...args) => UV('python', '-m', 'app', ...args);

/** Первый объект JSON в тексте, у которого есть ключ key (до и после него могут быть предупреждения). */
function jsonWithKey(text, key) {
  for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < text.length; i += 1) {
      const c = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth += 1;
      else if (c === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const obj = JSON.parse(text.slice(start, i + 1));
            if (obj && typeof obj === 'object' && key in obj) return obj;
          } catch { /* не JSON — ищем дальше */ }
          break;
        }
      }
    }
  }
  return null;
}

const NETWORK = /ConnectionError|ProxyError|ConnectTimeout|ReadTimeout|NameResolutionError|Max retries exceeded|Failed to (resolve|establish a new connection)|Temporary failure in name resolution|getaddrinfo failed|Name or service not known|nodename nor servname|Network is unreachable|SSLError|timed out|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout/i;

const versionKey = (v) => String(v).split(/[.+-]/).map((p) => (/^\d+$/.test(p) ? Number(p) : p));
function lowestVersion(list) {
  return [...list].sort((a, b) => {
    const x = versionKey(a);
    const y = versionKey(b);
    for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
      if (x[i] === y[i]) continue;
      if (x[i] === undefined) return -1;
      if (y[i] === undefined) return 1;
      return typeof x[i] === 'number' && typeof y[i] === 'number' ? x[i] - y[i] : String(x[i]).localeCompare(String(y[i]));
    }
    return 0;
  })[0];
}

/**
 * pip-audit --format json → находки; нет сети → network: false.
 * {"dependencies":[{"name","version","vulns":[{"id","fix_versions":[...],"aliases":[...]}]}|{"name","skip_reason"}],"fixes":[]}
 * Пакет без версии на PyPI (сам проект, skip_reason) — не находка. Один id в выводе бывает дважды — считается один раз.
 */
export function parsePipAudit(out, code) {
  const text = String(out ?? '');
  const obj = jsonWithKey(text, 'dependencies');
  if (!obj || !Array.isArray(obj.dependencies)) {
    if (code !== 0 && NETWORK.test(text)) return { network: false, findings: [] };
    if (code !== 0) return { network: true, findings: [], failed: true };
    return { network: true, findings: [] };
  }
  const findings = [];
  const seen = new Set();
  for (const dep of obj.dependencies) {
    for (const v of Array.isArray(dep?.vulns) ? dep.vulns : []) {
      if (!v?.id || seen.has(`${v.id} ${dep.name}`)) continue;
      seen.add(`${v.id} ${dep.name}`);
      const fixes = (Array.isArray(v.fix_versions) ? v.fix_versions : []).filter(Boolean);
      findings.push({
        id: v.id,
        package: String(dep.name ?? '?'),
        severity: '',
        ...(fixes.length ? { fixed: lowestVersion(fixes) } : {}),
        ...(Array.isArray(v.aliases) && v.aliases.length ? { aliases: v.aliases } : {}),
        url: `https://osv.dev/vulnerability/${v.id}`,
      });
    }
  }
  return { network: true, findings };
}

const isTest = (f) => /(^|\/)test_[^/]*\.py$/.test(f) || /_test\.py$/.test(f) || /(^|\/)conftest\.py$/.test(f);

/** Парный тест: app/auth/service.py → tests/auth/test_service.py; миграции → tests/test_migrations.py. */
function candidates(f) {
  const p = f.split('\\').join('/');
  const name = p.split('/').pop();
  if (!name.endsWith('.py') || name === '__init__.py' || name === '__main__.py' || name === 'conftest.py') return [];
  if (p.startsWith('migrations/')) return ['tests/test_migrations.py'];
  if (p.startsWith('app/')) {
    const dir = p.slice('app/'.length).split('/').slice(0, -1);
    return [['tests', ...dir, `test_${name}`].join('/')];
  }
  const dir = p.split('/').slice(0, -1);
  return [[...dir, `test_${name}`].join('/')];
}

export default {
  id: 'python',
  kind: 'backend',
  root: 'backend',
  detect: ['pyproject.toml'],
  code: { ext: ['.py'], skip: ['.venv/**', '**/__pycache__/**', '.mypy_cache/**', '.ruff_cache/**', '.pytest_cache/**'] },
  // запасной поиск секретов (без gitleaks) пропускает только окружение и кеши: код и шаблоны сканируются
  secretScanSkip: ['.venv/**', '**/__pycache__/**', '.ruff_cache/**', '.mypy_cache/**', '.pytest_cache/**'],
  tests: {
    isTest,
    candidates,
    // tests/ — тестовые дублёры и общая обвязка (memstore, store_suite, support): парный тест не нужен
    data: ['tests/', 'e2e/'],
  },
  lock: ['uv.lock'],
  notCounted: ['uv.lock', '**/fixtures/**', 'tests/auth/memstore.py', 'tests/auth/store_suite.py', 'tests/auth/fakes.py'],
  facets: {
    // Jinja2 и статика: backend/web/{templates,static}, обработчики — app/web
    templates: {
      detect: ['web/templates'],
      code: { ext: ['.html', '.css', '.js'], skip: ['web/static/vendor/**'] },
      notCounted: ['web/static/vendor/**'],
      ui: { ext: ['.html'], pages: 'web/templates/**/*.html', styles: 'web/static/**/*.css', syntax: 'jinja' },
      l10n: { glob: 'web/locales/*.json' },
    },
  },
  steps: {
    deps: [{ cmd: 'uv', args: ['sync', '--locked'] }],
    format: UV('ruff', 'format', '--check', '.'),
    lint: [UV('ruff', 'check', '.')],
    types: UV('mypy', 'app', 'tests'),
    test: UV('pytest', '-q'),
    build: UV('python', '-m', 'compileall', '-q', 'app', 'migrations'),
    // pip-audit проверяет окружение, которое поставил uv sync (pip внутри не нужен)
    audit: { ...UV('pip-audit', '--format', 'json', '--progress-spinner', 'off'), network: true, parse: parsePipAudit },
    // сквозные тесты — e2e/test_*.py; адрес продукта приходит в E2E_BASE_URL
    e2e: UV('pytest', '-q', 'e2e'),
  },
  run: {
    dev: APP('serve'),
    fmt: UV('ruff', 'format', '.'),
    migrate: {
      up: APP('migrate', 'up'),
      down: APP('migrate', 'down'),
      status: APP('migrate', 'status'),
    },
    serve: ({ host, port, adminPort }) => ({
      ...APP('serve'),
      env: { LISTEN_ADDR: `${host}:${port}`, ...(adminPort ? { INTERNAL_ADDR: `${host}:${adminPort}` } : {}) },
    }),
    qaUser: APP('user', 'create-qa'),
    adminFirst: (login) => APP('admin', 'first', '--login', login),
    health: { path: '/healthz' },
    ready: { path: '/readyz', on: 'admin' },
    port: 8080,
    adminPort: 9090,
  },
  env: {
    defaults: { APP_ENV: 'dev', LISTEN_ADDR: '127.0.0.1:8080', INTERNAL_ADDR: '127.0.0.1:9090' },
    generated: ['DATABASE_URL', 'SESSION_SECRET'],
  },
  envValues: {
    dev: { APP_ENV: 'dev' },
    test: { APP_ENV: 'test' },
    prod: { APP_ENV: 'prod' },
  },
  // uv add / uv pip install — за человеком: новая зависимость меняет uv.lock
  // uv run пропускает любую программу (uv run git push, uv run --with пакет), uv sync — обновление lock: только инструменты проекта
  permissions: [
    'Bash(uv run --no-sync ruff:*)', 'Bash(uv run --no-sync mypy:*)', 'Bash(uv run --no-sync pytest:*)',
    'Bash(uv run --no-sync pip-audit:*)', 'Bash(uv run --no-sync python -m app:*)', 'Bash(uv run --no-sync python -m compileall:*)',
    'Bash(uv sync --locked)',
  ],
  doctor: [
    {
      id: 'uv', cmd: ['uv', '--version'], min: '0.13',
      install: {
        windows: ['winget install --id astral-sh.uv -e --source winget --accept-source-agreements --accept-package-agreements'],
        mac: ['brew install uv'],
        linux: ['node "{scripts}/setup/uv-install.mjs"'],
      },
      postInstall: 'uv ищется по известным папкам; PATH не обязателен. Следом uv сам поставит Python 3.14.',
    },
    {
      // probe: код 0 — Python 3.14 есть (системный или поставленный uv); иначе первая строка — причина
      id: 'python', cmd: ['uv', 'python', 'find', '3.14'], check: 'probe', needs: 'uv',
      install: {
        windows: ['uv python install 3.14'],
        mac: ['uv python install 3.14'],
        linux: ['uv python install 3.14'],
      },
    },
    psql,
  ],
  ci: {
    // закреплено по SHA коммита: astral-sh/setup-uv v10.4.2
    setup: [{
      uses: 'astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951',
      with: { version: '0.13.14', 'python-version': '3.14', 'working-directory': 'backend', 'cache-dependency-glob': 'uv.lock' },
    }],
    services: postgresService,
  },
  gitignore: [
    'backend/.venv/', 'backend/**/__pycache__/', 'backend/.mypy_cache/', 'backend/.ruff_cache/', 'backend/.pytest_cache/',
    '.env', 'secrets/',
  ],
};

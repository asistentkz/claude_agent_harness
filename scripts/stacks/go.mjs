// Адаптер Go: chi, pgx, goose. Каркас templates/backend-go → backend/ проекта. docs/arch/stack-adapter.md §1, §6.
import { postgresService, psql } from './shared.mjs';

/** Объекты JSON, идущие подряд (govulncheck печатает поток с отступами). */
function jsonObjects(text) {
  const out = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = depth > 0;
    else if (c === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (c === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        try {
          out.push(JSON.parse(text.slice(start, i + 1)));
        } catch {
          /* обрывок — пропускаем */
        }
      }
    }
  }
  return out;
}

const NETWORK = /vuln\.go\.dev|fetching vulnerabilities|dial tcp|i\/o timeout|no such host|connection refused|TLS handshake timeout|503 Service Unavailable|502 Bad Gateway|504 Gateway Timeout/i;
const TOOL_DOWNLOAD = /proxy\.golang\.org|go: downloading|missing go\.sum entry|no required module provides/i;

/** Поток govulncheck -format json → находки с трассой вызова; нет сети → network: false. */
export function parseGovulncheck(out, code) {
  const text = String(out ?? '');
  const objs = jsonObjects(text);
  if (!objs.length) {
    if (code !== 0 && NETWORK.test(text) && !TOOL_DOWNLOAD.test(text)) return { network: false, findings: [] };
    if (code !== 0) return { network: true, findings: [], failed: true };
    return { network: true, findings: [] };
  }
  const osv = new Map();
  for (const o of objs) if (o.osv?.id) osv.set(o.osv.id, o.osv);
  const byId = new Map();
  for (const o of objs) {
    const f = o.finding;
    if (!f?.osv || !Array.isArray(f.trace) || !f.trace.length || !f.trace[0].function) continue;
    if (byId.has(f.osv)) continue;
    const top = f.trace[0];
    const desc = osv.get(f.osv);
    byId.set(f.osv, {
      id: f.osv,
      package: top.package ?? top.module ?? desc?.affected?.[0]?.package?.name ?? '?',
      severity: desc?.database_specific?.severity ?? '',
      ...(f.fixed_version ? { fixed: f.fixed_version } : {}),
      ...(top.module === 'stdlib' ? { stdlib: true } : {}),
      url: `https://pkg.go.dev/vuln/${f.osv}`,
    });
  }
  return { network: true, findings: [...byId.values()] };
}

const TOOL = ['tool', '-modfile=tools/go.mod'];

export default {
  id: 'go',
  kind: 'backend',
  root: 'backend',
  detect: ['go.mod'],
  code: { ext: ['.go'], skip: ['vendor/**', 'tools/**', '**/*.pb.go', '**/*_gen.go'] },
  // запасной поиск секретов (без gitleaks) пропускает только зависимости и кеши: tools/ и сгенерированный код сканируются
  secretScanSkip: ['vendor/**', '.cache/**'],
  tests: {
    isTest: (f) => f.endsWith('_test.go'),
    candidates: (f) => [f.replace(/\.go$/, '_test.go')],
    // authtest — тестовые дублёры для чужих тестов: парный тест не нужен, в размер PR не входят
    data: ['testdata/', 'internal/auth/authtest/'],
  },
  lock: ['go.sum', 'tools/go.sum'],
  notCounted: ['go.sum', 'tools/go.sum', '**/testdata/**', '**/*.golden', 'migrations/*.generated.sql', 'internal/auth/authtest/**'],
  facets: {
    // html/template и статика: backend/web/{templates,static}, обработчики — internal/web
    templates: {
      detect: ['web/templates'],
      code: { ext: ['.html', '.css', '.js'], skip: ['web/static/vendor/**'] },
      notCounted: ['web/static/vendor/**'],
      ui: { ext: ['.html'], pages: 'web/templates/**/*.html', styles: 'web/static/**/*.css', syntax: 'go' },
      l10n: { glob: 'web/locales/*.json' },
    },
  },
  steps: {
    format: { cmd: 'gofmt', args: ['-l', '.'], failIfOutput: true },
    lint: [
      { cmd: 'go', args: ['vet', './...'] },
      { cmd: 'go', args: [...TOOL, 'golangci-lint', 'run', './...'] },
    ],
    types: { cmd: 'go', args: ['build', './...'] },
    test: {
      cmd: 'go', args: ['test', './...', '-count=1'],
      ci: { cmd: 'go', args: ['test', './...', '-race', '-count=1'] },
    },
    build: { cmd: 'go', args: ['build', '-o', 'bin/server', './cmd/server'] },
    audit: { cmd: 'go', args: [...TOOL, 'govulncheck', '-format', 'json', './...'], network: true, parse: parseGovulncheck },
    // сквозные тесты — файлы с //go:build e2e; адрес продукта приходит в E2E_BASE_URL
    e2e: { cmd: 'go', args: ['test', '-tags', 'e2e', './e2e/...', '-count=1'] },
  },
  run: {
    dev: { cmd: 'go', args: ['run', './cmd/server'] },
    fmt: { cmd: 'gofmt', args: ['-w', '.'] },
    migrate: {
      up: { cmd: 'go', args: ['run', './cmd/server', 'migrate', 'up'] },
      down: { cmd: 'go', args: ['run', './cmd/server', 'migrate', 'down'] },
      status: { cmd: 'go', args: ['run', './cmd/server', 'migrate', 'status'] },
    },
    serve: ({ host, port, adminPort }) => ({
      cmd: 'go',
      args: ['run', './cmd/server'],
      env: { LISTEN_ADDR: `${host}:${port}`, ...(adminPort ? { INTERNAL_ADDR: `${host}:${adminPort}` } : {}) },
    }),
    qaUser: { cmd: 'go', args: ['run', './cmd/server', 'user', 'create-qa'] },
    adminFirst: (login) => ({ cmd: 'go', args: ['run', './cmd/server', 'admin', 'first', '--login', login] }),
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
  permissions: [
    'Bash(go test:*)', 'Bash(go vet:*)', 'Bash(go build:*)', 'Bash(go run:*)', 'Bash(gofmt:*)',
    'Bash(go tool -modfile=tools/go.mod:*)',
  ],
  doctor: [
    {
      id: 'go', cmd: ['go', 'version'], min: '1.26',
      // старший Go сам скачает нужную версию по go.mod, если GOTOOLCHAIN не local
      toolchainAuto: '1.21',
      install: {
        windows: ['winget install --id GoLang.Go -e --source winget --accept-source-agreements --accept-package-agreements'],
        mac: ['brew install go'],
        linux: ['sudo apt-get install -y golang-go'],
      },
      verify: { mac: 'сверить', linux: 'сверить: в дистрибутивах версия старая, запасной путь — архив с go.dev' },
      postInstall: 'Закрой и снова открой окно терминала — путь к go появится только после этого.',
    },
    psql,
  ],
  ci: {
    // закреплено по SHA коммита: actions/setup-go v5.6.0
    setup: [{ uses: 'actions/setup-go@40f1582b2485089dde7abd97c1529aa768e1baff', with: { 'go-version-file': 'backend/go.mod', 'cache-dependency-path': 'backend/go.sum' } }],
    services: postgresService,
  },
  gitignore: ['backend/bin/', '.env', 'secrets/', 'backend/.cache/'],
};

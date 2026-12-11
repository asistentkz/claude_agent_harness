// Адаптер PHP: Laravel 13, PostgreSQL, Blade. Каркас templates/backend-php → backend/ проекта. docs/arch/stack-adapter.md §1–§2.
// Composer не ставится в систему: шаг deps кладёт закреплённый composer.phar (sha256) в backend/.tools/.
import { join } from 'node:path';
import { SCRIPTS_DIR } from '../lib/project.mjs';
import { postgresService, psql } from './shared.mjs';

const PHP_SETUP = join(SCRIPTS_DIR, 'setup', 'php-setup.mjs');
const COMPOSER = '.tools/composer.phar';

/** Первый объект JSON в тексте, у которого есть ключ key (до него composer может напечатать предупреждения). */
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

const NETWORK = /curl error|could not resolve host|failed to open stream|network is unreachable|connection (refused|timed out)|operation timed out|ssl connect error|you are offline|unable to connect|getaddrinfo|php_network_getaddresses|no such host|502 bad gateway|503 service unavailable|504 gateway timeout/i;

/** composer audit --format=json → находки; нет сети → network: false. Брошенные пакеты (abandoned) — не уязвимость. */
export function parseComposerAudit(out, code) {
  const text = String(out ?? '');
  const obj = jsonWithKey(text, 'advisories');
  if (!obj) {
    if (code !== 0 && NETWORK.test(text)) return { network: false, findings: [] };
    if (code !== 0) return { network: true, findings: [], failed: true };
    return { network: true, findings: [] };
  }
  const groups = Array.isArray(obj.advisories) ? obj.advisories : Object.values(obj.advisories ?? {});
  const findings = [];
  const seen = new Set();
  for (const list of groups) {
    for (const a of Array.isArray(list) ? list : Object.values(list ?? {})) {
      const id = a?.advisoryId ?? a?.cve;
      if (!id || seen.has(`${id} ${a.packageName}`)) continue;
      seen.add(`${id} ${a.packageName}`);
      findings.push({
        id,
        package: a.packageName ?? '?',
        severity: a.severity ?? '',
        ...(a.cve ? { cve: a.cve } : {}),
        ...(a.affectedVersions ? { affected: a.affectedVersions } : {}),
        ...(a.link ? { url: a.link } : {}),
      });
    }
  }
  return { network: true, findings };
}

const artisan = (...args) => ({ cmd: 'php', args: ['artisan', ...args] });

export default {
  id: 'php',
  kind: 'backend',
  root: 'backend',
  detect: ['composer.json', 'artisan'],
  // шаблоны Blade считает фасет templates; vendor, кеши и .tools — не код продукта
  code: { ext: ['.php'], skip: ['vendor/**', 'storage/**', 'bootstrap/cache/**', '.tools/**', 'resources/views/**'] },
  tests: {
    isTest: (f) => /(^|\/)tests\/.*Test\.php$/.test(f),
    // app/Http/Middleware/RequestId.php → tests/Unit/Http/Middleware/RequestIdTest.php или то же в tests/Feature
    candidates: (f) => {
      const m = /^app\/(.+)\.php$/.exec(f);
      return m ? [`tests/Unit/${m[1]}Test.php`, `tests/Feature/${m[1]}Test.php`] : [];
    },
    data: ['tests/fixtures/'],
  },
  lock: ['composer.lock'],
  // поиск секретов не ходит в зависимости и кеши (код продукта в них не пишется)
  secretScanSkip: ['vendor/', '.tools/', 'storage/framework/', 'bootstrap/cache/', '.phpunit.cache/'],
  notCounted: ['composer.lock', 'tests/fixtures/**'],
  facets: {
    // Blade: resources/views, статика — public/static, переводы — lang/<язык>.json
    templates: {
      detect: ['resources/views'],
      code: { ext: ['.blade.php', '.css', '.js'], skip: ['vendor/**', 'storage/**', 'public/static/vendor/**'] },
      notCounted: ['public/static/vendor/**'],
      ui: { ext: ['.blade.php'], pages: 'resources/views/**/*.blade.php', styles: 'public/static/**/*.css', syntax: 'blade' },
      l10n: { glob: 'lang/*.json' },
    },
  },
  steps: {
    // php --version первым: без PHP шаг красный «php не установлен», а не ошибка скрипта.
    // Установка строго по composer.lock уязвимостями не блокируется (блок Composer — только при подборе
    // версий в update/require): их решает шаг audit с исключениями security-exceptions.yaml.
    // --no-scripts: скрипты composer.json — код проекта, при установке зависимостей они не нужны.
    deps: [
      { cmd: 'php', args: ['--version'] },
      { cmd: process.execPath, args: [PHP_SETUP, '--composer'] },
      { cmd: 'php', args: [COMPOSER, 'install', '--no-interaction', '--no-progress', '--prefer-dist', '--no-scripts'], timeoutMs: 30 * 60_000 },
    ],
    format: { cmd: 'php', args: ['vendor/bin/pint', '--test'] },
    lint: [{ cmd: 'php', args: ['vendor/bin/phpstan', 'analyse', '--no-progress', '--memory-limit=1G'] }],
    test: { cmd: 'php', args: ['vendor/bin/phpunit'] },
    audit: { cmd: 'php', args: [COMPOSER, 'audit', '--locked', '--format=json'], network: true, parse: parseComposerAudit },
    // сквозные тесты — tests/E2E; адрес продукта приходит в E2E_BASE_URL
    e2e: { cmd: 'php', args: ['vendor/bin/phpunit', '--testsuite', 'E2E'] },
  },
  run: {
    dev: { cmd: 'php', args: ['-S', '127.0.0.1:8080', '-t', 'public', 'server.php'] },
    fmt: { cmd: 'php', args: ['vendor/bin/pint'] },
    migrate: {
      up: artisan('migrate', '--force'),
      down: artisan('migrate:rollback', '--step=1'),
      status: artisan('migrate:status'),
    },
    // служебного порта нет: /internal/* на том же адресе за LoopbackOnly
    serve: ({ host, port }) => ({ cmd: 'php', args: ['-S', `${host}:${port}`, '-t', 'public', 'server.php'] }),
    qaUser: artisan('user:create-qa'),
    adminFirst: (login) => artisan('admin:first', `--login=${login}`),
    health: { path: '/healthz' },
    ready: { path: '/internal/readyz', on: 'public' },
    port: 8080,
  },
  env: {
    defaults: { APP_ENV: 'dev' },
    generated: ['DATABASE_URL', { name: 'APP_KEY', bytes: 32, encoding: 'base64', prefix: 'base64:' }],
  },
  envValues: {
    dev: { APP_ENV: 'dev' },
    test: { APP_ENV: 'test' },
    prod: { APP_ENV: 'prod' },
  },
  // узко: не весь artisan (tinker, key:generate, env:* — за человеком); composer require — тоже за человеком
  permissions: [
    'Bash(php vendor/bin/phpunit:*)', 'Bash(php vendor/bin/pint:*)', 'Bash(php vendor/bin/phpstan:*)',
    'Bash(php artisan migrate:status:*)', 'Bash(php artisan route:list:*)', 'Bash(php artisan make:*)',
  ],
  doctor: [
    {
      id: 'php', cmd: ['php', '--version'], min: '8.4',
      install: {
        windows: ['winget install --id PHP.PHP.8.5 -e --source winget --accept-source-agreements --accept-package-agreements'],
        mac: ['brew install php@8.5', 'brew link --overwrite --force php@8.5'],
        linux: ['sudo apt-get install -y php-cli php-pgsql php-mbstring php-xml php-intl php-curl php-zip'],
      },
      verify: {
        mac: 'сверить',
        linux: 'сверить: в Ubuntu 24.04 штатный PHP 8.3 — нужен ppa:ondrej/php (sudo add-apt-repository ppa:ondrej/php) и пакеты php8.5-*',
      },
      postInstall: 'php ищется по известным папкам; PATH не обязателен. На Windows следом php-ext включит расширения в php.ini.',
    },
    {
      // probe: код 0 — расширения и argon2id есть; иначе первая строка — чего не хватает
      id: 'php-ext', cmd: [process.execPath, PHP_SETUP, '--check'], check: 'probe', needs: 'php',
      install: {
        windows: ['node "{scripts}/setup/php-setup.mjs"'],
        mac: ['brew reinstall php@8.5'],
        linux: ['sudo apt-get install -y php-pgsql php-mbstring php-xml php-intl php-curl php-zip'],
      },
      verify: { linux: 'сверить: с ppa:ondrej/php пакеты называются php8.5-pgsql, php8.5-intl и т. д.' },
    },
    psql,
  ],
  ci: {
    // закреплено по SHA коммита: shivammathur/setup-php 2.40.0
    setup: [{
      uses: 'shivammathur/setup-php@eb7c497e18156a6bbabfef1d3a82760b9eda3962',
      with: { 'php-version': '8.5', extensions: 'curl, fileinfo, intl, mbstring, openssl, pdo_pgsql, pgsql, sodium, zip', coverage: 'none', tools: 'none' },
    }],
    services: postgresService,
  },
  gitignore: [
    'backend/vendor/', 'backend/.tools/', 'backend/.phpunit.cache/', 'backend/storage/logs/*.log', 'backend/bootstrap/cache/*.php',
    '.env', 'secrets/',
  ],
};

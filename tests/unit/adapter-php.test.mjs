// Адаптер php (Laravel): поля контракта v2 со значениями стека — команды, порты, готовность, env, doctor, CI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { importRepo, ROOT } from '../helpers.mjs';

const php = (await importRepo('scripts/stacks/php.mjs')).default;
const shared = await importRepo('scripts/stacks/shared.mjs');
const { checkAdapter } = await importRepo('scripts/stacks/index.mjs');
const makeTemplates = (await importRepo('scripts/stacks/templates.mjs')).default;

const SETUP = path.join(ROOT, 'scripts', 'setup', 'php-setup.mjs');

test('php.mjs проходит контракт; признаки — composer.json и artisan; lock — composer.lock', () => {
  assert.deepEqual(checkAdapter(php), []);
  assert.equal(php.root, 'backend');
  assert.deepEqual(php.detect, ['composer.json', 'artisan']);
  assert.deepEqual(php.lock, ['composer.lock']);
  assert.ok(php.notCounted.includes('composer.lock'));
  assert.deepEqual(php.secretScanSkip, ['vendor/', '.tools/', 'storage/framework/', 'bootstrap/cache/', '.phpunit.cache/']);
});

test('код и тесты: vendor, кеши, .tools и шаблоны — не код; тест к app/X.php — tests/Unit|Feature/XTest.php', () => {
  for (const s of ['vendor/**', 'storage/**', 'bootstrap/cache/**', '.tools/**', 'resources/views/**']) assert.ok(php.code.skip.includes(s), s);
  assert.equal(php.tests.isTest('tests/Unit/Auth/PasswordRulesTest.php'), true);
  assert.equal(php.tests.isTest('tests/TestCase.php'), false);
  assert.equal(php.tests.isTest('app/Auth/PasswordRules.php'), false);
  assert.deepEqual(php.tests.candidates('app/Http/Middleware/RequestId.php'), ['tests/Unit/Http/Middleware/RequestIdTest.php', 'tests/Feature/Http/Middleware/RequestIdTest.php']);
  assert.deepEqual(php.tests.candidates('config/app.php'), []);
  assert.deepEqual(php.tests.candidates('database/migrations/2026_01_01_000000_auth.php'), []);
});

test('deps: php --version (без PHP — «php не установлен»), node php-setup.mjs --composer, установка по lock без скриптов', () => {
  const [version, fetch, install] = php.steps.deps;
  assert.deepEqual(version, { cmd: 'php', args: ['--version'] });
  assert.equal(fetch.cmd, process.execPath);
  assert.deepEqual(fetch.args, [SETUP, '--composer']);
  assert.equal(install.cmd, 'php');
  assert.deepEqual(install.args.slice(0, 2), ['.tools/composer.phar', 'install']);
  assert.ok(install.args.includes('--no-interaction'));
  assert.ok(install.args.includes('--no-scripts'), 'скрипты composer.json при установке не запускаются');
  assert.ok(!install.args.includes('--no-security-blocking'), 'установка из lock и так не блокируется уязвимостями');
});

test('шаги: pint --test, phpstan, phpunit, composer audit; types и build нет; e2e — свой набор', () => {
  assert.deepEqual(php.steps.format, { cmd: 'php', args: ['vendor/bin/pint', '--test'] });
  assert.deepEqual(php.steps.lint[0].args.slice(0, 2), ['vendor/bin/phpstan', 'analyse']);
  assert.deepEqual(php.steps.test, { cmd: 'php', args: ['vendor/bin/phpunit'] });
  assert.equal(php.steps.types, undefined);
  assert.equal(php.steps.build, undefined);
  assert.deepEqual(php.steps.e2e.args, ['vendor/bin/phpunit', '--testsuite', 'E2E']);
  assert.equal(php.steps.audit.args[0], '.tools/composer.phar');
});

test('запуск: php -S host:port -t public server.php; готовность /internal/readyz на публичном; служебного порта нет', () => {
  assert.deepEqual(php.run.serve({ host: '127.0.0.1', port: 18080, adminPort: null }), { cmd: 'php', args: ['-S', '127.0.0.1:18080', '-t', 'public', 'server.php'] });
  assert.deepEqual(php.run.ready, { path: '/internal/readyz', on: 'public' });
  assert.equal(php.run.health.path, '/healthz');
  assert.equal(php.run.port, 8080);
  assert.equal(php.run.adminPort, undefined);
  assert.deepEqual(php.run.dev.args, ['-S', '127.0.0.1:8080', '-t', 'public', 'server.php']);
});

test('миграции и служебные команды — artisan; откат на один шаг', () => {
  assert.deepEqual(php.run.migrate.up.args, ['artisan', 'migrate', '--force']);
  assert.deepEqual(php.run.migrate.down.args, ['artisan', 'migrate:rollback', '--step=1']);
  assert.deepEqual(php.run.migrate.status.args, ['artisan', 'migrate:status']);
  assert.deepEqual(php.run.qaUser.args, ['artisan', 'user:create-qa']);
  assert.deepEqual(php.run.adminFirst('anna').args, ['artisan', 'admin:first', '--login=anna']);
  assert.deepEqual(php.run.fmt.args, ['vendor/bin/pint']);
});

test('env: APP_ENV по умолчанию dev; порождаются DATABASE_URL и APP_KEY (base64:, 32 байта)', () => {
  assert.deepEqual(php.env.defaults, { APP_ENV: 'dev' });
  assert.deepEqual(php.env.generated, ['DATABASE_URL', { name: 'APP_KEY', bytes: 32, encoding: 'base64', prefix: 'base64:' }]);
  assert.deepEqual(Object.keys(php.envValues), ['dev', 'test', 'prod']);
});

test('doctor: php ≥ 8.4 (winget PHP.PHP.8.5), php-ext — probe через php-setup.mjs --check после php; psql общий', () => {
  const [p, ext, psql] = php.doctor;
  assert.equal(p.id, 'php');
  assert.equal(p.min, '8.4');
  assert.deepEqual(p.install.windows, ['winget install --id PHP.PHP.8.5 -e --source winget --accept-source-agreements --accept-package-agreements']);
  assert.ok(p.install.mac.some((c) => /php@8\.5/.test(c)));
  assert.ok(p.install.linux[0].includes('php-pgsql'));
  assert.match(p.verify.linux, /ppa/);
  assert.equal(ext.id, 'php-ext');
  assert.equal(ext.check, 'probe');
  assert.equal(ext.needs, 'php');
  assert.deepEqual(ext.cmd, [process.execPath, SETUP, '--check']);
  assert.equal(ext.install.windows[0], 'node "{scripts}/setup/php-setup.mjs"');
  assert.equal(ext.when, undefined);
  assert.deepEqual(psql, shared.psql);
});

test('разрешения узкие: phpunit, pint, phpstan, migrate:status, route:list, make: — не весь artisan', () => {
  assert.deepEqual(php.permissions, [
    'Bash(php vendor/bin/phpunit:*)', 'Bash(php vendor/bin/pint:*)', 'Bash(php vendor/bin/phpstan:*)',
    'Bash(php artisan migrate:status:*)', 'Bash(php artisan route:list:*)', 'Bash(php artisan make:*)',
  ]);
  for (const p of php.permissions) assert.doesNotMatch(p, /tinker|key:generate|env:|composer|artisan:\*/);
});

test('gitignore: vendor, .tools, кеши; storage/ и bootstrap/cache — содержимое, но не их .gitignore', () => {
  for (const g of ['backend/vendor/', 'backend/.tools/', 'backend/storage/logs/*.log', 'backend/bootstrap/cache/*.php', '.env', 'secrets/']) assert.ok(php.gitignore.includes(g), g);
  assert.ok(!php.gitignore.includes('backend/storage/'));
});

test('CI: setup-php 2.40.0 по SHA с расширениями каркаса; сервис postgres общий', () => {
  const [step] = php.ci.setup;
  assert.equal(step.uses, 'shivammathur/setup-php@eb7c497e18156a6bbabfef1d3a82760b9eda3962');
  assert.equal(step.with['php-version'], '8.5');
  for (const e of ['pdo_pgsql', 'intl', 'sodium', 'zip', 'mbstring']) assert.match(step.with.extensions, new RegExp(`\\b${e}\\b`));
  assert.deepEqual(php.ci.services, shared.postgresService);
});

test('фасет templates: Blade в resources/views, статика public/, переводы lang/*.json', () => {
  const t = php.facets.templates;
  assert.equal(t.ui.syntax, 'blade');
  assert.deepEqual(t.ui.ext, ['.blade.php']);
  assert.equal(t.ui.pages, 'resources/views/**/*.blade.php');
  assert.equal(t.ui.styles, 'public/static/**/*.css');
  assert.equal(t.l10n.glob, 'lang/*.json');
  assert.deepEqual(t.detect, ['resources/views']);
  assert.deepEqual(checkAdapter(makeTemplates(t, php)), []);
});

// ---- образ и сборка каркаса PHP: текст Dockerfile, .dockerignore проекта и composer.json ----------------

const readRepo = (rel) => fs.readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8');

test('Dockerfile PHP: Apache на LISTEN_ADDR (по умолчанию loopback), сеть хоста, без совета «вся сеть моста»', () => {
  const df = readRepo('templates/backend-php/Dockerfile');
  assert.match(df, /sed -ri 's\/\^Listen 80\$\/Listen \$\{LISTEN_ADDR\}\/'/);
  assert.match(df, /^ENV LISTEN_ADDR=127\.0\.0\.1:8080$/m);
  assert.match(df, /--network host --env-file/);
  assert.doesNotMatch(df, /-p 127\.0\.0\.1:8080:8080 --env-file/, 'основной рецепт — сеть хоста');
  assert.doesNotMatch(df, /добавь его сеть в TRUSTED_PROXIES/);
  assert.match(df, /шлюза моста с \/32/);
});

test('Dockerfile PHP: процессы, тело, каталоги, статика, /internal 404, токены не в журнал', () => {
  const df = readRepo('templates/backend-php/Dockerfile');
  assert.match(df, /<IfModule mpm_prefork_module>\s+MaxRequestWorkers 16\s+<\/IfModule>/);
  assert.match(df, /LimitRequestBody 65536/);
  assert.match(df, /post_max_size = 64K/);
  assert.match(df, /Options -Indexes/);
  assert.match(df, /Header always set X-Content-Type-Options nosniff/);
  assert.match(df, /a2enmod headers rewrite/);
  assert.match(df, /<Directory \/var\/www\/html\/public\/static>[\s\S]*php_admin_flag engine off[\s\S]*<\/Directory>/);
  assert.match(df, /RewriteRule \^\/internal\(\/\|\$\) - \[R=404,L\]/);
  assert.doesNotMatch(df, /Require local/, 'снаружи 404, а не 403');
  assert.match(df, /SetEnvIf Request_URI "\^\/invite\/" tokenurl/);
  assert.match(df, /CustomLog \S+ ah_access env=!tokenurl/);
  assert.match(df, /CustomLog \S+ ah_token env=tokenurl/);
  assert.doesNotMatch(df.match(/LogFormat .* ah_token/)[0], /%r|%U/, 'строка для /invite/ без пути');
  assert.match(df, /a2disconf other-vhosts-access-log/);
  assert.doesNotMatch(df, /COPY backend\/storage/, 'storage/ — пустые каталоги, не копия с машины');
  assert.match(df, /mkdir -p storage\/app storage\/framework\/cache\/data/);
  assert.match(df, /bootstrap\/cache lang/);
});

test('.dockerignore проекта: .env на любой глубине, vendor, .tools, storage и кеш bootstrap PHP', () => {
  const lines = readRepo('templates/project/.dockerignore').split(/\r?\n/);
  for (const l of ['**/.env', 'backend/vendor', 'backend/.tools', 'backend/storage', 'backend/bootstrap/cache/*.php']) assert.ok(lines.includes(l), l);
});

test('composer.json каркаса: post-autoload-dump чистит кеш пакетов без artisan; без config.audit', () => {
  const composer = JSON.parse(readRepo('templates/backend-php/composer.json'));
  const [script] = composer.scripts['post-autoload-dump'];
  assert.match(script, /^@php -r /);
  assert.doesNotMatch(script, /artisan|\$/, 'без artisan и без $ — оболочка POSIX подставила бы переменную');
  assert.match(script, /bootstrap\/cache\/packages\.php/);
  assert.match(script, /bootstrap\/cache\/services\.php/);
  assert.equal(composer.config.audit, undefined);
});

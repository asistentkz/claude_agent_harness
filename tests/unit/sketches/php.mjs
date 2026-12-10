// Набросок адаптера 0.3 (stack-adapter.md §6.2): проверка вместимости контракта, не поставляется.
const parseComposerAudit = (out) => ({ network: !/curl error|Could not resolve/.test(out), findings: [] });

export default {
  id: 'php', kind: 'backend', root: 'backend',
  detect: ['composer.json', 'artisan'],
  code: { ext: ['.php'], skip: ['vendor/**', 'storage/**', 'bootstrap/cache/**'] },
  tests: {
    isTest: (f) => /Test\.php$/.test(f),
    candidates: (f) => [f.replace(/^app\/(.+)\.php$/, 'tests/Unit/$1Test.php')],
    data: ['tests/fixtures/'],
  },
  lock: ['composer.lock'], notCounted: ['composer.lock'],
  steps: {
    format: { cmd: 'vendor/bin/pint', args: ['--test'] },
    lint: [{ cmd: 'vendor/bin/phpstan', args: ['analyse', '--no-progress'] }],
    test: { cmd: 'php', args: ['artisan', 'test'] },
    audit: { cmd: 'composer', args: ['audit', '--format=json'], network: true, parse: parseComposerAudit },
  },
  run: {
    dev: { cmd: 'php', args: ['artisan', 'serve'] },
    migrate: {
      up: { cmd: 'php', args: ['artisan', 'migrate', '--force'] },
      down: { cmd: 'php', args: ['artisan', 'migrate:rollback'] },
      status: { cmd: 'php', args: ['artisan', 'migrate:status'] },
    },
    health: { path: '/healthz' }, port: 8000,
  },
  env: { defaults: { APP_ENV: 'dev' }, generated: ['DATABASE_URL', 'APP_KEY'] },
  permissions: ['Bash(php artisan test:*)'],
  doctor: [
    { id: 'php', cmd: ['php', '--version'], min: '8.3', install: { windows: ['winget install --id PHP.PHP.8.3 -e'], mac: ['brew install php'], linux: ['sudo apt-get install -y php-cli'] } },
    { id: 'composer', cmd: ['composer', '--version'], install: { windows: ['winget install --id Composer.Composer -e'], mac: ['brew install composer'], linux: ['sudo apt-get install -y composer'] } },
  ],
  gitignore: ['vendor/', '.env', 'secrets/'],
};

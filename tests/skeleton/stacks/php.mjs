// Реестр каркаса PHP (Laravel) для тестов skeleton, parity и qa-login. Поля — как у go.mjs.
export default {
  id: 'php',
  template: 'templates/backend-php',
  pages: {
    layout: 'resources/views/layout.blade.php',
    login: 'resources/views/pages/login.blade.php',
    set_password: 'resources/views/pages/set_password.blade.php',
    home: 'resources/views/pages/home.blade.php',
    error: 'resources/views/pages/error.blade.php',
  },
  css: 'public/static/app.css',
  forbidden: ['vendor', '.tools', '.env', '.phpunit.cache', 'bootstrap/cache/packages.php', 'bootstrap/cache/services.php', 'storage/logs/laravel.log'],
  csrfField: '_token',
  // phpunit печатает причины пропуска (displayDetailsOnSkippedTests): с базой этой строки быть не должно
  dbTest: { cmd: 'php', args: ['vendor/bin/phpunit'], skipMarker: 'TEST_DATABASE_URL is not set' },
};

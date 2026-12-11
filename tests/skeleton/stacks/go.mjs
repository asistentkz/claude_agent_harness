// Реестр каркаса Go для тестов skeleton, parity и qa-login. Каркас Go — эталон: с ним сверяются остальные стеки.
// Поля: id (= имя файла и адаптера), template (каталог каркаса от корня репо), pages (страницы от каркаса),
// css (общий app.css), forbidden (чего в каркасе быть не должно: сборки, зависимости, кеши), csrfField (поле CSRF в форме),
// lack?() — своя проверка рантайма сверх doctor адаптера (null — всё есть),
// dbTest? — прямой прогон тестов стека с TEST_DATABASE_URL: { cmd, args, skipMarker } — в выводе не должно быть skipMarker
// (тесты с базой не пропустились молча).
export default {
  id: 'go',
  template: 'templates/backend-go',
  pages: {
    layout: 'web/templates/layout.html',
    login: 'web/templates/pages/login.html',
    set_password: 'web/templates/pages/set_password.html',
    home: 'web/templates/pages/home.html',
    error: 'web/templates/pages/error.html',
  },
  css: 'web/static/app.css',
  forbidden: ['bin', 'vendor', '.cache', '.env'],
  csrfField: '_csrf',
  dbTest: { cmd: 'go', args: ['test', '-v', './...'], skipMarker: 'TEST_DATABASE_URL is not set' },
};

// Реестр каркаса Python для тестов skeleton, parity и qa-login (образец и поля — stacks/go.mjs).
export default {
  id: 'python',
  template: 'templates/backend-python',
  pages: {
    layout: 'web/templates/layout.html',
    login: 'web/templates/pages/login.html',
    set_password: 'web/templates/pages/set_password.html',
    home: 'web/templates/pages/home.html',
    error: 'web/templates/pages/error.html',
  },
  css: 'web/static/app.css',
  forbidden: ['.venv', '.env', '__pycache__', 'app/__pycache__', '.mypy_cache', '.ruff_cache', '.pytest_cache'],
  csrfField: '_csrf',
  dbTest: { cmd: 'uv', args: ['run', '--no-sync', 'pytest', '-q', '-rs'], skipMarker: 'TEST_DATABASE_URL is not set' },
};

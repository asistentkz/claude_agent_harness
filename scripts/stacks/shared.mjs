// Общее для адаптеров бэкенда: требование psql для doctor и сервис PostgreSQL для CI проекта.
// Каждый бэкенд берёт их отсюда, чтобы установка и CI базы не расходились между стеками.

/** psql — клиент PostgreSQL: init-env создаёт им роль и базы. {scripts} — абсолютный путь scripts/ работающей копии. */
export const psql = {
  id: 'psql', cmd: ['psql', '--version'], min: '16', when: 'storage-postgres',
  install: {
    windows: ['node "{scripts}/setup/pg-install.mjs"'],
    mac: ['brew install postgresql@16'],
    linux: ['sudo apt-get install -y postgresql postgresql-client'],
  },
  verify: { linux: 'сверить' },
  postInstall: 'psql ищется по известным папкам; PATH не обязателен.',
};

/** Сервис postgres для .github/workflows/ah-check.yml проекта: пароль — из секрета CI_PG. */
export const postgresService = {
  postgres: {
    image: 'postgres:16',
    env: { POSTGRES_PASSWORD: '${{ secrets.CI_PG }}' },
    ports: ['5432:5432'],
    options: '--health-cmd pg_isready --health-interval 5s --health-timeout 5s --health-retries 10',
  },
};

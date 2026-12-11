# Контракт стек-адаптера

Различия между языками и фреймворками живут **только** в адаптере: `scripts/stacks/<id>.mjs` (`export default`). Общий код (`ah-check`, `doctor`, `sync-to-project`, `init-env`, `run`, `test-pairing`, `ui-lint`, `l10n-parity`, `qa/start-local`, `validate-manifest`) команд стека не знает и ничего не ветвит по `if language === 'go'`. Новый стек — новый файл адаптера плюс каркас и профиль; ядро не правится.

`scripts/stacks/index.mjs` читает манифест и возвращает список адаптеров проекта в порядке `[backend, frontend?]`: для `backend.language: go` — `go`; для `frontend.kind: templates` — `templates` (фасет); для `vite` — `vite`. Идентификаторы `go`, `python`, `php`, `templates`, `vite`. Шаги в выводе получают имя `<id>:<шаг>` (`go:lint`, `templates:ui`).

## 1. Интерфейс

```ts
type Cmd = { cmd: string; args?: string[]; cwd?: string; env?: Record<string,string>;
             failIfOutput?: boolean };         // красный, если команда что-то напечатала (gofmt -l)

type Adapter = {
  id: 'go' | 'python' | 'php' | 'templates' | 'vite';
  kind: 'backend' | 'frontend';
  root: string;                    // каталог кода относительно корня проекта

  detect: string[];                // файлы-признаки в корне стека (хотя бы один существует)
  code: { ext: string[]; skip: string[] };           // что считается кодом; skip — glob'ы
  tests: {
    pairing?: boolean;                               // false — файлы адаптера в парности не участвуют
    isTest(file: string): boolean;
    candidates(file: string): string[];              // где ждать парный тест для файла кода
    data: string[];                                  // каталоги данных тестов (не код)
  };
  lock: string[];                  // lock-файлы (не считаются в diffSize)
  notCounted: string[];            // glob'ы, не входящие в размер PR (сюда же lock)

  ui?: { ext: string[]; pages: string };             // файлы разметки и glob страниц (для ui-lint, qa)
  l10n?: { glob: string };                           // файлы переводов (для l10n-parity)

  steps?: {                        // у фасета без команд (templates) отсутствует
    format?: Cmd;                  // проверка форматирования, не переписывание
    lint?: Cmd[];
    types?: Cmd;
    test?: Cmd & { ci?: Cmd };     // ci — вариант для CI (например с -race)
    build?: Cmd;
    audit?: Cmd & { parse(out: string, code: number): AuditResult; network: true };
  };

  run?: {                          // запуск разработки и служебные команды
    dev: Cmd;
    migrate?: { up: Cmd; down: Cmd; status: Cmd };
    health: { path: string; adminPort?: boolean };   // что проверять, чтобы считать запуск удавшимся
    port: number;                  // порт по умолчанию
  };

  env?: {
    defaults: Record<string,string>;      // безопасные значения без секретов
    generated: string[];                  // имена, значения которых init-env порождает сам
  };
  envValues?: { dev: Record<string,string>; test: Record<string,string>; prod: Record<string,string> };

  permissions: string[];           // строки разрешений Claude Code для .claude/settings.json проекта
  doctor: DoctorReq[];             // что должно быть установлено на машине
  ci?: { setup: CiStep[]; services?: Record<string, unknown> };
  gitignore: string[];             // строки в .gitignore проекта
};

type DoctorReq = {
  id: string;                      // 'go', 'psql', 'chrome'
  cmd: string[];                   // как узнать версию: ['go','version']
  min?: string;                    // минимальная версия
  when?: 'storage-postgres' | 'frontend' | 'always';
  install: { windows: string[]; mac: string[]; linux: string[] };   // команды для ОС
  postInstall?: string;            // что сказать (PATH, перезапуск)
};

type AuditResult = {
  network: boolean;                // false — ответ не получен из-за сети (→ warn «не проверено»)
  findings: { id: string; package: string; severity: string; fixed?: string; url?: string }[];
};
```

`templates.mjs` — адаптер-фасет: `kind: 'frontend'`, без `steps`, `run`, `env`. Он добавляет к бэкенду только `ui`, `l10n`, `doctor` (Chrome), `permissions`, `gitignore`.

## 2. Семантика полей и потребители

| Поле | Семантика | Читают |
|---|---|---|
| `id`, `kind`, `root` | идентификация; `root` — `cwd` по умолчанию для команд | все |
| `detect` | проверка, что каркас стека на месте. Нет признака → `ah-check` красный: «каркас `<id>` не найден» (не «стек не настроен») | `ah-check`, `validate-manifest` (`--phase 0.4`) |
| `code.ext/skip` | что есть «код» для парности, размера, секрет-скана | `test-pairing`, `lib.diffSize`, `secret-scan` |
| `tests.isTest` | отличить файл теста от кода | `test-pairing`, `diffSize` |
| `tests.candidates` | где искать парный тест (`foo.go` → `foo_test.go`). Пустой список у файла — файл в парности не участвует | `test-pairing` |
| `tests.pairing` | `false` — адаптер в парности пропускается целиком (фасет `templates`: разметку проверяют QA и сквозные тесты) | `test-pairing` |
| `tests.data` | каталоги фикстур | `test-pairing` (исключает из «кода») |
| `lock`, `notCounted` | не считаются в размере PR (правило 300–400, потолок 500). Кодом в размере считаются только файлы внутри `root` адаптера с расширением из `code.ext`; `.harness/`, `docs/`, `design/`, `qa/`, `00-status.md` и всё вне корней адаптеров — не код | `lib.diffSize`, `ah-check` шаг `pr-size` |
| `ui` | расширения и страницы для проверки меток и токенов | `ui-lint`, `hooks/ah-post-edit-ui-lint`, `qa/plan-check` |
| `l10n.glob` | файлы переводов; ключи сверяются между языками из `project.languages`. Один язык — шаг пропускается | `l10n-parity` |
| `steps.*` | команды проверки в порядке: format → lint → types → test → build → audit | `ah-check` |
| `steps.test.ci` | в CI вместо `test` (расширенный набор: гонки, чистая база) | `ah-check --ci` |
| `run.dev` | запуск продукта для разработки и QA | `run.mjs dev`, `qa/start-local` |
| `run.migrate.*` | миграции вверх, вниз (только dev/test), статус | `run.mjs migrate-*`, `ah-check --ci` (миграции с нуля) |
| `run.health` | по какому пути и порту ждать готовность; `adminPort: true` — на служебном порту | `qa/start-local`, шаг 7.5 |
| `env.defaults`, `env.generated`, `envValues` | состав `.env` по средам | `init-env` (единственный писатель `.env`) |
| `permissions` | строки `Bash(...)` разрешений, добавляются в `.claude/settings.json` проекта; секреты запрещены на чтение там же | `sync-to-project` |
| `doctor` | обязательное окружение | `doctor`, `setup/fresh-env` |
| `ci.setup/services` | шаги и сервисы для `ah-check.yml` | `sync-to-project` (рендер) |
| `gitignore` | строки `.gitignore` проекта; `sync-to-project` добавляет недостающие | `sync-to-project` |

## 3. Поведение `ah-check` в трёх случаях

`ah-check` — единственная команда проверки, локально и в CI (`--ci`); CI проекта тонкий: checkout, setup, сервисы, `node .harness/scripts/ah-check.mjs --ci`. Шаги выполняются по порядку и не прерываются первой красной (печатается весь список), итоговый код ≠ 0, если красный любой.

### 3.1. Нет инструмента

Команда шага не найдена (`ENOENT`, `command not found`, `не является внутренней`) → шаг **красный** с именем: `✗ go:lint — golangci-lint не установлен (go tool -modfile=tools/go.mod golangci-lint)`. Никакого «пропущено». Подсказка — команда установки из `doctor`. Исключения — только явные `skip` с причиной, заданные манифестом (например `l10n-parity` при одном языке).

### 3.2. Нет сети (аудит зависимостей)

`steps.audit.network: true` — шаг нуждается в сети. Адаптерная `parse(out, code)` возвращает `network: false`, когда ответ не получен (таймаут, DNS, 5xx базы уязвимостей). Тогда шаг **жёлтый**: `⚠ go:audit — не проверено (нет сети)`. Предупреждение не валит `ah-check`, но **блокирует шаг 6.2**: `ah-check --delivery` требует аудит с сетью; не получилось — поставка стоит, на доске 6.2 остаётся `▶`/`⏸`.

### 3.3. Нет исправления

Аудит нашёл уязвимость. Порядок:

1. Есть `fixed` → красный: «обнови `<package>` до `<fixed>`».
2. Нет `fixed` (или обновление ломает код) → допустимо **исключение** в `security-exceptions.yaml` в корне проекта (схема `schema/security-exceptions.schema.json`):

   ```yaml
   - id: GO-2026-0001          # идентификатор уязвимости (как в выводе аудита)
     package: example.org/lib
     reason: исправления нет; путь вызова из нашего кода не достижим
     owner: Иван
     added: 2026-12-10
     expires: 2027-01-05       # не позже added + 30 дней
   ```

3. `ah-check` фильтрует находки по исключениям. Срок `expires - added > 30` → красный («исключение больше 30 дней»). `expires` в прошлом → красный («исключение просрочено: решай заново»). Запись без `reason`/`owner` — красный.
4. Файл `security-exceptions.yaml` правит человек по слову (хук `ah-guard` не запрещает, но `ah-security` режимов task/product обязан отметить каждое исключение в отчёте).

### 3.4. Прочие правила

- `format` — проверка без переписывания (`failIfOutput`); переписывание — отдельная команда `run.mjs fmt`, которую агент вызывает осознанно.
- Шаг получает таймаут (по умолчанию 10 мин, переопределяется `Cmd.timeoutMs`); таймаут — красный с названием.
- Вывод красного шага печатается хвостом (последние 40 строк); секреты из вывода вырезает `secret-scan`-фильтр (значения переменных из `.env` маскируются).
- Общие шаги ядра (не от адаптера): `manifest`, `secrets` (`secret-scan`), `pairing` (`test-pairing`), `pr-size`, `rules` (по `rules-index.json`), `l10n`, `ui`, `links` (если есть `docs/`).

## 4. Адаптер `go.mjs` (0.1)

Каркас в `templates/backend-go/` → в проект `backend/`. Все команды выполняются из `backend/`.

```js
export default {
  id: 'go', kind: 'backend', root: 'backend',
  detect: ['go.mod'],
  code: { ext: ['.go'], skip: ['vendor/**', 'tools/**', '**/*.pb.go', '**/*_gen.go'] },
  tests: {
    isTest: f => f.endsWith('_test.go'),
    candidates: f => [f.replace(/\.go$/, '_test.go')],
    data: ['testdata/'],
  },
  lock: ['go.sum', 'tools/go.sum'],
  notCounted: ['go.sum', 'tools/go.sum', '**/testdata/**', '**/*.golden', 'migrations/*.generated.sql'],
  steps: {
    format: { cmd: 'gofmt', args: ['-l', '.'], failIfOutput: true },
    lint: [
      { cmd: 'go', args: ['vet', './...'] },
      { cmd: 'go', args: ['tool', '-modfile=tools/go.mod', 'golangci-lint', 'run', './...'] },
    ],
    types: { cmd: 'go', args: ['build', './...'] },
    test: { cmd: 'go', args: ['test', './...', '-count=1'],
            ci: { cmd: 'go', args: ['test', './...', '-race', '-count=1'] } },
    build: { cmd: 'go', args: ['build', '-o', 'bin/server', './cmd/server'] },
    audit: { cmd: 'go', args: ['tool', '-modfile=tools/go.mod', 'govulncheck', '-format', 'json', './...'],
             network: true, parse: parseGovulncheck },
  },
  run: {
    dev: { cmd: 'go', args: ['run', './cmd/server'] },
    migrate: {
      up:     { cmd: 'go', args: ['run', './cmd/server', 'migrate', 'up'] },
      down:   { cmd: 'go', args: ['run', './cmd/server', 'migrate', 'down'] },   // сам сервер отказывает вне dev/test
      status: { cmd: 'go', args: ['run', './cmd/server', 'migrate', 'status'] },
    },
    health: { path: '/healthz', adminPort: false },     // /readyz — на служебном 127.0.0.1:9090
    port: 8080,
  },
  env: {
    defaults: { APP_ENV: 'dev', LISTEN_ADDR: '127.0.0.1:8080', INTERNAL_ADDR: '127.0.0.1:9090' },
    generated: ['DATABASE_URL', 'SESSION_SECRET'],
  },
  envValues: {
    dev:  { APP_ENV: 'dev' },
    test: { APP_ENV: 'test' },
    prod: { APP_ENV: 'prod' },
  },
  permissions: [
    'Bash(go test:*)', 'Bash(go vet:*)', 'Bash(go build:*)', 'Bash(gofmt:*)',
    'Bash(go tool -modfile=tools/go.mod:*)',
    'Bash(node .harness/scripts/run.mjs:*)',
  ],
  doctor: [
    { id: 'go', cmd: ['go', 'version'], min: '1.23',          // «свежий Go»: сверить минимум на старте 0.1
      install: {
        windows: ['winget install --id GoLang.Go -e'],         // сверить на чистой машине
        mac:     ['brew install go'],
        linux:   ['sudo apt-get install -y golang-go'],        // в дистрибутивах версия старая: сверить на чистой машине; запасной путь — архив с go.dev
      },
      postInstall: 'Закрой и снова открой окно терминала — путь к go появится только после этого.' },
    { id: 'psql', cmd: ['psql', '--version'], min: '16', when: 'storage-postgres',
      install: {
        windows: ['node .harness/scripts/setup/pg-install.mjs'],  // winget + пароль суперпользователя в pgpass
        mac:     ['brew install postgresql@16'],
        linux:   ['sudo apt-get install -y postgresql postgresql-client'],   // сверить на чистой машине
      },
      postInstall: 'psql ищется по известным папкам; PATH не обязателен.' },
  ],
  ci: {
    // закреплено по SHA коммита: actions/setup-go v5.6.0
    setup: [{ uses: 'actions/setup-go@40f1582b2485089dde7abd97c1529aa768e1baff', with: { 'go-version-file': 'backend/go.mod', 'cache-dependency-path': 'backend/go.sum' } }],
    services: { postgres: { image: 'postgres:16', env: { POSTGRES_PASSWORD: '${{ secrets.CI_PG }}' }, ports: ['5432:5432'] } },
    // дополнительные CI-шаги ядра: -race (steps.test.ci), миграции с нуля вверх-вниз-вверх, docker build
  },
  gitignore: ['backend/bin/', '.env', 'secrets/', 'backend/.cache/'],
};
```

Примечания:

- `parseGovulncheck` читает потоковый JSON govulncheck: записи `finding` с непустой трассой вызова — реальные уязвимости; `osv` — описание; `fixed_version` пуст — нет исправления. Ошибка сети (`failed to fetch`, `dial tcp`) → `network: false`.
- `go tool -modfile=tools/go.mod …` держит линтер и govulncheck в отдельном модуле `backend/tools/go.mod`: версии зафиксированы, зависимости продукта не засоряются.
- `golangci-lint` и `govulncheck` ставятся на первом запуске командой `go tool` (загружает по `tools/go.sum`); при отсутствии сети на самом первом запуске шаг красный «нет инструмента» (а не warn): без линтера продолжать нельзя.
- `DATABASE_URL` порождает `init-env`: пароль из `pgpass` → пользователь ОС (brew) → инструкция человеку; значение в чат не печатается. При `storage none` переменная не создаётся, запуск идёт с `NO_DATABASE=1`.
- Каркас читает конфиг строго: нет `APP_ENV` или `DATABASE_URL` (и нет `NO_DATABASE`) — понятный выход с кодом 2.

## 5. Адаптер `templates.mjs` (0.1, фасет)

Серверные шаблоны Go (`html/template`) и статика: каркас в `backend/web/{templates,static}` и `backend/internal/web`. Команд нет — всё делает бэкенд-адаптер; фасет подключает проверки разметки.

```js
export default {
  id: 'templates', kind: 'frontend', root: 'backend',
  detect: ['web/templates'],
  code: { ext: ['.html', '.css', '.js'], skip: ['web/static/vendor/**'] },
  tests: { pairing: false, isTest: () => false, candidates: () => [], data: [] },   // разметка тестируется через qa и сквозные тесты бэкенда
  lock: [], notCounted: ['web/static/vendor/**'],
  ui: { ext: ['.html'], pages: 'web/templates/**/*.html' },
  l10n: { glob: 'web/locales/*.json' },
  permissions: [],
  doctor: [
    { id: 'chrome', cmd: ['chrome', '--version'], when: 'frontend',
      install: {
        windows: ['winget install --id Google.Chrome -e'],         // сверить на чистой машине
        mac:     ['brew install --cask google-chrome'],
        linux:   ['sudo apt-get install -y chromium'],             // имя пакета зависит от дистрибутива: сверить
      },
      postInstall: 'Chrome ищется по известным путям; запуск без окна делает драйвер QA.' },
  ],
  gitignore: [],
};
```

Проверка «Chrome есть» не через PATH, а по известным путям (`C:\Program Files\Google\Chrome\Application\chrome.exe`, `/Applications/Google Chrome.app/…`, `chromium`, `google-chrome`) — эту логику держит `doctor` общая, а `cmd` фасета служит запасным вариантом.

## 6. Наброски будущих адаптеров (проверка вместимости контракта)

Не поставляются в 0.1. Цель — показать, что каждое поле имеет место в новых стеках без правок ядра. Всё, что я не уверен — помечено «сверить».

### 6.1. `python.mjs` (0.2: FastAPI + Alembic + uv)

```js
export default {
  id: 'python', kind: 'backend', root: 'backend',
  detect: ['pyproject.toml'],
  code: { ext: ['.py'], skip: ['.venv/**', 'migrations/versions/**'] },
  tests: { isTest: f => /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(f),
           candidates: f => [f.replace(/([^/]+)\.py$/, 'tests/test_$1.py')], data: ['tests/data/'] },
  lock: ['uv.lock'], notCounted: ['uv.lock', 'migrations/versions/**'],
  steps: {
    format: { cmd: 'uv', args: ['run', 'ruff', 'format', '--check', '.'] },
    lint:   [{ cmd: 'uv', args: ['run', 'ruff', 'check', '.'] }],
    types:  { cmd: 'uv', args: ['run', 'mypy', '.'] },                 // или pyright: решить в 0.2
    test:   { cmd: 'uv', args: ['run', 'pytest', '-q'], ci: { cmd: 'uv', args: ['run', 'pytest', '-q', '-p', 'no:cacheprovider'] } },
    build:  { cmd: 'docker', args: ['build', '-t', 'app', '.'] },
    audit:  { cmd: 'uv', args: ['run', 'pip-audit'], network: true, parse: parsePipAudit },
  },
  run: { dev: { cmd: 'uv', args: ['run', 'fastapi', 'dev'] },
         migrate: { up: { cmd: 'uv', args: ['run', 'alembic', 'upgrade', 'head'] },
                    down: { cmd: 'uv', args: ['run', 'alembic', 'downgrade', '-1'] },
                    status: { cmd: 'uv', args: ['run', 'alembic', 'current'] } },
         health: { path: '/healthz' }, port: 8000 },
  doctor: [{ id: 'uv', cmd: ['uv', '--version'], install: { windows: ['winget install --id astral-sh.uv -e'], mac: ['brew install uv'], linux: ['curl -LsSf https://astral.sh/uv/install.sh | sh'] } }],   // сверить
  // env, permissions, ci, gitignore — по аналогии с go
};
```

Вмещается: все поля — те же; новое только `Cmd`, которые уже есть. Служебный порт (второй uvicorn) — вопрос каркаса, не адаптера (`parity.md`).

### 6.2. `php.mjs` (0.3: Laravel)

```js
export default {
  id: 'php', kind: 'backend', root: 'backend',
  detect: ['composer.json', 'artisan'],
  code: { ext: ['.php'], skip: ['vendor/**', 'storage/**', 'bootstrap/cache/**'] },
  tests: { isTest: f => /Test\.php$/.test(f), candidates: f => [f.replace(/^app\/(.+)\.php$/, 'tests/Unit/$1Test.php')], data: ['tests/fixtures/'] },
  lock: ['composer.lock'], notCounted: ['composer.lock'],
  steps: {
    format: { cmd: 'vendor/bin/pint', args: ['--test'] },
    lint:   [{ cmd: 'vendor/bin/phpstan', args: ['analyse', '--no-progress'] }],
    test:   { cmd: 'php', args: ['artisan', 'test'] },
    audit:  { cmd: 'composer', args: ['audit', '--format=json'], network: true, parse: parseComposerAudit },
  },
  run: { dev: { cmd: 'php', args: ['artisan', 'serve'] },
         migrate: { up: { cmd: 'php', args: ['artisan', 'migrate', '--force'] },
                    down: { cmd: 'php', args: ['artisan', 'migrate:rollback'] },
                    status: { cmd: 'php', args: ['artisan', 'migrate:status'] } },
         health: { path: '/healthz' }, port: 8000 },
  doctor: [{ id: 'php', cmd: ['php', '--version'], min: '8.3', install: { windows: ['winget install --id PHP.PHP.8.3 -e'], mac: ['brew install php'], linux: ['sudo apt-get install -y php-cli'] } },   // сверить
           { id: 'composer', cmd: ['composer', '--version'], install: { windows: ['winget install --id Composer.Composer -e'], mac: ['brew install composer'], linux: ['sudo apt-get install -y composer'] } }],
};
```

Вмещается. `types` отсутствует (допустимо: поле необязательно, шаг не создаётся без красного — отсутствие шага не есть отсутствие инструмента). Служебный `/internal/readyz` за loopback-middleware — в каркасе; адаптеру достаточно `health.path`.

### 6.3. `vite.mjs` (0.4: React / Vue / Svelte + TypeScript)

```js
export default {
  id: 'vite', kind: 'frontend', root: 'frontend',
  detect: ['package.json', 'vite.config.ts'],
  code: { ext: ['.ts', '.tsx', '.vue', '.svelte'], skip: ['node_modules/**', 'dist/**'] },
  tests: { isTest: f => /\.(test|spec)\.[tj]sx?$/.test(f), candidates: f => [f.replace(/\.(tsx?|vue|svelte)$/, '.test.ts')], data: ['src/__fixtures__/'] },
  lock: ['package-lock.json'], notCounted: ['package-lock.json'],
  ui: { ext: ['.tsx', '.vue', '.svelte'], pages: 'src/pages/**/*' },
  l10n: { glob: 'src/locales/*.json' },
  steps: {
    format: { cmd: 'npx', args: ['prettier', '--check', '.'] },
    lint:   [{ cmd: 'npx', args: ['eslint', '.'] }],
    types:  { cmd: 'npx', args: ['tsc', '--noEmit'] },
    test:   { cmd: 'npx', args: ['vitest', 'run'] },
    build:  { cmd: 'npx', args: ['vite', 'build'] },
    audit:  { cmd: 'npm', args: ['audit', '--json'], network: true, parse: parseNpmAudit },
  },
  run: { dev: { cmd: 'npm', args: ['run', 'dev'] }, health: { path: '/' }, port: 5173 },
  doctor: [{ id: 'node', cmd: ['node', '--version'], min: '20', install: { windows: ['winget install --id OpenJS.NodeJS.LTS -e'], mac: ['brew install node'], linux: ['sudo apt-get install -y nodejs'] } }],   // сверить
};
```

Вмещается. Два адаптера в проекте (backend + vite): `ah-check` идёт по обоим, `qa/start-local` поднимает `run.dev` каждого, `root` различает каталоги. Отсутствие `run.migrate` у фронтенда нормально.

### 6.4. Вывод о вместимости

| Нужда стека | Где живёт | Меняет ядро? |
|---|---|---|
| другая команда/менеджер пакетов | `steps`, `run` | нет |
| другой формат тестов/lock | `tests`, `lock`, `notCounted` | нет |
| другая разметка страниц | `ui`, `l10n` | нет |
| свой аудит и формат вывода | `audit.parse` | нет |
| несколько адаптеров на проект | `stacks/index.mjs` | нет |
| свой способ запуска служебного порта | каркас, `run.health.adminPort` | нет |
| нужен новый тип шага (например `e2e`) | **расширение интерфейса** (необязательное поле) | да, но обратно совместимо |

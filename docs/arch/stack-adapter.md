# Контракт стек-адаптера

Различия между языками и фреймворками живут **только** в адаптере: `scripts/stacks/<id>.mjs` (`export default`). Общий код (`ah-check`, `doctor`, `sync-to-project`, `init-env`, `run`, `test-pairing`, `ui-lint`, `l10n-parity`, `qa/start-local`, `validate-manifest`) команд стека не знает и ничего не ветвит по `if language === 'go'`. Новый стек — новый файл адаптера плюс каркас и профиль; ядро не правится.

`scripts/stacks/index.mjs` читает манифест и возвращает список адаптеров проекта в порядке `[backend, frontend?]`: для `backend.language` — адаптер бэкенда (`go`, `python`, `php`); для `frontend.kind: templates` — фасет `templates`, собранный из раскладки, которую объявил бэкенд (`facets.templates`); для `vite` — `vite`. Бэкенд без `facets.templates` при `kind: templates` — понятная ошибка «стек не объявляет раскладку серверных шаблонов». Шаги в выводе получают имя `<id>:<шаг>` (`go:lint`, `python:testdb`).

Контракт — версия 2 (выпуск 0.2). §1–§2 заморожены: поле меняется только с новой версией контракта; `checkAdapter` в `index.mjs` проверяет ровно эту форму, тест `tests/unit/adapter-contract.test.mjs` гоняет её по всем поставляемым адаптерам.

## 1. Интерфейс

```ts
type Cmd = {
  cmd: string;                     // имя exe из PATH (go, gofmt, uv, php) или process.execPath (node);
                                   // путь к обёртке (vendor/bin/x, *.bat, *.cmd) запрещён: без оболочки на Windows не запустится
  args?: string[]; cwd?: string;   // cwd — от корня проекта; по умолчанию root адаптера
  env?: Record<string, string>;
  failIfOutput?: boolean;          // красный, если команда что-то напечатала (gofmt -l)
  timeoutMs?: number;              // по умолчанию 10 мин
};

type Adapter = {
  id: 'go' | 'python' | 'php' | 'templates' | 'vite';
  kind: 'backend' | 'frontend';
  root: string;                    // каталог кода относительно корня проекта

  detect: string[];                // файлы-признаки в корне стека (хотя бы один существует)
  code: { ext: string[]; skip: string[] };           // что считается кодом; skip — glob'ы
  secretScanSkip?: string[];       // glob'ы зависимостей и кешей, которые не идут в запасной поиск секретов
  tests: {
    pairing?: boolean;                               // false — файлы адаптера в парности не участвуют
    isTest(file: string): boolean;
    candidates(file: string): string[];              // где ждать парный тест для файла кода
    data: string[];                                  // каталоги данных тестов (не код)
  };
  lock: string[];                  // lock-файлы (не считаются в diffSize)
  notCounted: string[];            // glob'ы, не входящие в размер PR (сюда же lock)

  facets?: {                       // раскладка экрана, которую бэкенд умеет отдавать
    templates?: {
      detect: string[];
      code: { ext: string[]; skip: string[] };
      notCounted?: string[];
      ui: { ext: string[]; pages: string; styles?: string; syntax: 'go' | 'jinja' | 'blade' };
      l10n: { glob: string };
    };
  };
  ui?: { ext: string[]; pages: string; styles?: string; syntax?: 'go' | 'jinja' | 'blade' };   // у фасета
  l10n?: { glob: string };                                                                     // у фасета

  steps?: {                        // у фасета без команд (templates) отсутствует
    deps?: Cmd[];                  // зависимости (uv sync --locked, composer install); красный — остальные шаги «не запускался»
    format?: Cmd;                  // проверка форматирования, не переписывание
    lint?: Cmd[];
    types?: Cmd;
    test?: Cmd & { ci?: Cmd };     // ci — вариант для CI (например с -race)
    build?: Cmd;
    audit?: Cmd & { parse(out: string, code: number): AuditResult; network: true };
    e2e?: Cmd;                     // сквозные тесты; адрес продукта — в E2E_BASE_URL
  };

  run?: {                          // запуск и служебные команды
    dev: Cmd;                      // разработка (run.mjs dev)
    serve(addr: { host: string; port: number; adminPort: number | null }): Cmd;   // запуск на заданных портах (QA, паритет)
    fmt?: Cmd;                     // переписать форматирование (run.mjs fmt)
    migrate?: { up: Cmd; down: Cmd; status: Cmd };
    qaUser?: Cmd;                  // тестовый пользователь для QA (только dev/test), secrets/qa-user.json
    adminFirst?(login: string): Cmd;                 // первый администратор, ссылка — в secrets/first-admin.txt
    health: { path: string };                        // жив ли процесс (без базы)
    ready?: { path: string; on: 'admin' | 'public' };   // готов ли (с базой); admin — на служебном порту
    port: number;                  // публичный порт по умолчанию
    adminPort?: number;            // служебный порт (/readyz, /metrics), если он есть
  };

  env?: {
    defaults: Record<string, string>;                // безопасные значения без секретов
    generated: Array<string | { name: string; bytes?: number; encoding?: 'hex' | 'base64'; prefix?: string }>;
  };                                                 // строка — 32 байта hex; объект — например APP_KEY base64:…
  envValues?: { dev: Record<string,string>; test: Record<string,string>; prod: Record<string,string> };

  permissions: string[];           // строки разрешений Claude Code для .claude/settings.json проекта
  doctor: DoctorReq[];             // что должно быть установлено на машине
  ci?: { setup: CiStep[]; services?: Record<string, unknown>; env?: Record<string, string> };
  gitignore: string[];             // строки в .gitignore проекта
};

type DoctorReq = {
  id: string;                      // 'go', 'uv', 'python', 'php', 'php-ext', 'psql', 'chrome'
  cmd: string[];                   // как узнать версию (['go','version']) или пробная команда (check: 'probe')
  min?: string;                    // минимальная версия
  when?: 'storage-postgres' | 'frontend' | 'always';
  check?: 'version' | 'probe';     // probe: код 0 — есть, иначе первая строка вывода — причина
  needs?: string;                  // id требования этого адаптера, которое ставится раньше (uv → python)
  install: { windows: string[]; mac: string[]; linux: string[] };   // {scripts} → абсолютный путь scripts/ работающей копии
  paths?: { windows?: string[]; mac?: string[]; linux?: string[] }; // известные папки (%VAR%, ~)
  verify?: { windows?: string; mac?: string; linux?: string };      // что сверить на чистой машине
  toolchainAuto?: string;          // с этой версии инструмент сам скачивает нужную (Go: GOTOOLCHAIN=auto)
  postInstall?: string;            // что сказать (PATH, перезапуск)
};

type AuditResult = {
  network: boolean;                // false — ответ не получен из-за сети (→ warn «не проверено»)
  findings: { id: string; package: string; severity: string; fixed?: string; url?: string }[];
  failed?: boolean;                // команда упала не из-за сети и не из-за находок
};
```

`templates.mjs` — фабрика фасета: `(layout, backend) => adapter` с `kind: 'frontend'`, `root` бэкенда, без `steps`, `run`, `env`. Общее у всех стеков — Chrome в `doctor` и `tests.pairing: false`; раскладку (`detect`, `code`, `ui` с синтаксисом, `l10n`) даёт `backend.facets.templates`.

Общие требования бэкендов — `scripts/stacks/shared.mjs`: `psql` (клиент PostgreSQL для `init-env`) и `postgresService` (сервис для CI проекта). Известные папки инструментов (`go`, `psql`, `uv`, `php`) — `scripts/lib/tools.mjs`.

## 2. Семантика полей и потребители

| Поле | Семантика | Читают |
|---|---|---|
| `id`, `kind`, `root` | идентификация; `root` — `cwd` по умолчанию для команд | все |
| `detect` | проверка, что каркас стека на месте. Нет признака → `ah-check` красный: «каркас `<id>` не найден» (не «стек не настроен») | `ah-check`, `validate-manifest` (`--phase 0.4`) |
| `code.ext/skip` | что есть «код» для парности и размера; `skip` в поиске секретов не участвует | `test-pairing`, `lib.diffSize` |
| `secretScanSkip` | необязательное: glob'ы от `root` только для зависимостей и кешей (`vendor/`, `.venv/`, `.tools/`, `storage/framework/`, `bootstrap/cache/`, `__pycache__/`, `.ruff_cache/`, `.mypy_cache/`, `.pytest_cache/`, `.phpunit.cache/`) — их не читает запасной поиск секретов (без gitleaks). Код, шаблоны и сгенерированные файлы сканируются всегда. Нет поля — сканируется всё, кроме общих служебных папок обхода | `ah-check` шаг `secrets`, `secret-scan` |
| `tests.isTest` | отличить файл теста от кода | `test-pairing`, `diffSize` |
| `tests.candidates` | где искать парный тест (`foo.go` → `foo_test.go`). Пустой список у файла — файл в парности не участвует | `test-pairing` |
| `tests.pairing` | `false` — адаптер в парности пропускается целиком (фасет `templates`: разметку проверяют QA и сквозные тесты) | `test-pairing` |
| `tests.data` | каталоги фикстур | `test-pairing` (исключает из «кода») |
| `lock`, `notCounted` | не считаются в размере PR (правило 300–400, потолок 500). Кодом в размере считаются только файлы внутри `root` адаптера с расширением из `code.ext`; `.harness/`, `docs/`, `design/`, `qa/`, `00-status.md` и всё вне корней адаптеров — не код | `lib.diffSize`, `ah-check` шаг `pr-size` |
| `facets.templates` | раскладка серверных шаблонов бэкенда; из неё `index.mjs` собирает фасет `templates` | `stacks/index.mjs` |
| `ui` | расширения, страницы, стили и синтаксис шаблона: код шаблона маскируется до проверки (`go` — `{{ }}`; `jinja` — `{{ }}`, `{% %}`, `{# #}`; `blade` — `{{-- --}}`, `{{ }}`, `{!! !!}`, `@php…@endphp`, `@директива(…)`) | `ui-lint`, `hooks/ah-post-edit-ui-lint`, `qa/plan-check` |
| `l10n.glob` | файлы переводов; ключи сверяются между языками из `project.languages`. Один язык — шаг пропускается | `l10n-parity` |
| `steps.*` | команды проверки в порядке: deps → [migrate в `--ci`] → format → lint → types → [testdb] → test → build → audit. Красный `deps` — остальные шаги адаптера красные «не запускался» (не skip) | `ah-check` |
| `steps.test.ci` | в CI вместо `test` (расширенный набор: гонки, чистая база) | `ah-check --ci` |
| `steps.e2e` | сквозные тесты; нет поля — `run.mjs test --e2e` отвечает «у стека нет сквозных тестов», код 1 | `run.mjs test --e2e` |
| шаг `<id>:testdb` | ядро, не адаптер: при `storage: postgres` и известном `TEST_DATABASE_URL` (окружение или `.env`, значение не печатается) — `run.migrate.up` на тестовую базу, затем `test` с этой переменной. Нет переменной — skip с причиной, в `--ci` — красный | `ah-check`, `run.mjs test` |
| `run.dev` | запуск продукта для разработки | `run.mjs dev` |
| `run.serve(addr)` | запуск на заданных портах: Go и Python — `LISTEN_ADDR`/`INTERNAL_ADDR` в `env`, PHP — `-S host:port` | `qa/start-local`, тесты паритета |
| `run.migrate.*` | миграции вверх, вниз (только dev/test), статус; в `--ci` — с нуля вверх-вниз-вверх (шаг `<id>:migrate`) сразу после `deps`, до остальных шагов | `run.mjs migrate-*`, `ah-check --ci`, `qa/start-local` |
| `run.qaUser`, `run.adminFirst(login)` | тестовый пользователь QA; первый администратор | `qa/login`, `run.mjs admin-first --login` |
| `run.health`, `run.ready`, `run.port`, `run.adminPort` | что ждать после запуска: `health` на публичном порту; при postgres — `ready` на служебном (`on: 'admin'`, Go и Python `/readyz`) или публичном (`on: 'public'`, PHP `/internal/readyz` за loopback) | `qa/start-local`, шаг 7.5 |
| `env.defaults`, `env.generated`, `envValues` | состав `.env` по средам; `DATABASE_URL`, `TEST_DATABASE_URL`, `QA_DATABASE_URL` — одна строка libpq (`postgres://…?sslmode=disable`) для всех стеков, каркас сам приводит её к своему драйверу | `init-env` (единственный писатель `.env`) |
| `permissions` | строки `Bash(...)` разрешений, добавляются в `.claude/settings.json` проекта; шаблон харнесса команд стека не держит | `sync-to-project` |
| `doctor` | обязательное окружение: `check: 'probe'`, `needs` (порядок установки в `fresh-env`), `{scripts}` в командах установки (до шага 0.3 `.harness/` ещё нет). Папки рантайма (требования без `when`), найденные по известным путям, ставятся в начало PATH каждой команды адаптера — шаг зовёт тот же exe, что видит doctor | `doctor`, `setup/fresh-env`, `ah-check`, `run.mjs`, `qa/*` |
| `ci.setup/services/env` | шаги, сервисы и переменные для `ah-check.yml`; при postgres ядро добавляет `DATABASE_URL` и `TEST_DATABASE_URL` | `sync-to-project` (рендер) |
| `gitignore` | строки `.gitignore` проекта; `sync-to-project` добавляет недостающие | `sync-to-project` |

## 3. Поведение `ah-check` в трёх случаях

`ah-check` — единственная команда проверки, локально и в CI (`--ci`); CI проекта тонкий: checkout, setup, сервисы, `node .harness/scripts/ah-check.mjs --ci`. Шаги выполняются по порядку и не прерываются первой красной (печатается весь список), итоговый код ≠ 0, если красный любой. Исключение одно: красный `deps` — остальные шаги этого адаптера красные «не запускался» (без зависимостей их результат ничего не значит).

### 3.1. Нет инструмента

Команда шага не найдена (`ENOENT`, `command not found`, `не является внутренней`) → шаг **красный** с именем: `✗ python:lint — uv не установлен (uv run --no-sync ruff check .)`. Никакого «пропущено». Подсказка — команда установки из `doctor`. Исключения — только явные `skip` с причиной, заданные манифестом (например `l10n-parity` при одном языке) или ядром (`<id>:testdb` без `TEST_DATABASE_URL` локально).

Инструмент ищется так же, как его ищет `doctor`: папки рантайма (требования без `when`), найденные по известным путям `scripts/lib/tools.mjs`, ставятся в начало PATH команды. Старый `php` или `python` в PATH не перебивает тот, что видит `doctor`. `AH_TOOLS_PATH_ONLY=1` выключает известные папки (только PATH) — для тестов «нет инструмента».

### 3.2. Нет сети (аудит зависимостей)

`steps.audit.network: true` — шаг нуждается в сети. Адаптерная `parse(out, code)` возвращает `network: false`, когда ответ не получен (таймаут, DNS, 5xx базы уязвимостей). Тогда шаг **жёлтый**: `⚠ php:audit — не проверено (нет сети)`. Предупреждение не валит `ah-check`, но **блокирует шаг 6.2**: `ah-check --delivery` требует аудит с сетью; не получилось — поставка стоит, на доске 6.2 остаётся `▶`/`⏸`.

| Стек | Аудит | Разбор вывода |
|---|---|---|
| Go | `govulncheck -format json` | `parseGovulncheck`: только находки с трассой вызова из нашего кода |
| Python | `pip-audit --format json` по окружению `uv sync` | `parsePipAudit`: `fixed` — наименьшая из `fix_versions` |
| PHP | `composer.phar audit --locked --format=json` | `parseComposerAudit`: брошенные пакеты (abandoned) — не уязвимость |

### 3.3. Нет исправления

Аудит нашёл уязвимость. Порядок:

1. Есть `fixed` → красный: «обнови `<package>` до `<fixed>`».
2. Нет `fixed` (или обновление ломает код) → допустимо **исключение** в `security-exceptions.yaml` в корне проекта (схема `schema/security-exceptions.schema.json`):

   ```yaml
   - id: GO-2026-0001          # идентификатор уязвимости (как в выводе аудита: GO-…, PYSEC-…, GHSA-…)
     package: example.org/lib
     reason: исправления нет; путь вызова из нашего кода не достижим
     owner: Иван
     added: 2026-12-10
     expires: 2027-01-05       # не позже added + 30 дней
   ```

3. `ah-check` фильтрует находки по исключениям. Срок `expires - added > 30` → красный («исключение больше 30 дней»). `expires` в прошлом → красный («исключение просрочено: решай заново»). Запись без `reason`/`owner` — красный.
4. Файл `security-exceptions.yaml` правит человек по слову (хук `ah-guard` не запрещает, но `ah-security` режимов task/product обязан отметить каждое исключение в отчёте).

### 3.4. Прочие правила

- Порядок шагов адаптера: `deps` → [`<id>:migrate` в `--ci`: с нуля вверх-вниз-вверх] → `format` → `lint` → `types` → [`<id>:testdb`] → `test` → `build` → `audit`. Нет поля — нет шага (отсутствие `types` у PHP не красное).
- Шаг `<id>:testdb` — ядро, не адаптер: при `storage: postgres` и известном `TEST_DATABASE_URL` (окружение или `.env`, значение не печатается) ядро гонит `run.migrate.up` на тестовую базу и передаёт переменную шагу `test`. Нет переменной — skip с причиной, в `--ci` — красный. Включён для всех стеков, в том числе в проектах на Go, созданных на 0.1.0.
- `format` — проверка без переписывания (`failIfOutput` у `gofmt -l`, код выхода у `ruff format --check` и `pint --test`); переписывание — отдельная команда `run.mjs fmt`, которую агент вызывает осознанно.
- Шаг получает таймаут (по умолчанию 10 мин, переопределяется `Cmd.timeoutMs`); таймаут — красный с названием.
- Вывод красного шага печатается хвостом (последние 40 строк); секреты из вывода вырезает `secret-scan`-фильтр (значения переменных из `.env` маскируются).
- Общие шаги ядра (не от адаптера): `manifest`, `secrets` (`secret-scan`), `pairing` (`test-pairing`), `pr-size`, `rules` (по `rules-index.json`), `l10n`, `ui`, `links` (если есть `docs/`).

## 4. Фасет `templates.mjs`

Фабрика `templates(layout, backend)`: `layout` — `backend.facets.templates`, `root` — бэкенда (команды выполняет он). Своего у фасета только общее: требование Chrome в `doctor` (`when: 'frontend'`, поиск по известным путям `paths`, `cmd` — запасной вариант) и `tests.pairing: false` — разметку проверяют QA и сквозные тесты бэкенда.

| Стек | `detect` | Страницы (`ui.pages`) | Стили | `ui.syntax` | Переводы (`l10n.glob`) |
|---|---|---|---|---|---|
| Go | `web/templates` | `web/templates/**/*.html` | `web/static/**/*.css` | `go` | `web/locales/*.json` |
| Python | `web/templates` | `web/templates/**/*.html` | `web/static/**/*.css` | `jinja` | `web/locales/*.json` |
| PHP | `resources/views` | `resources/views/**/*.blade.php` | `public/static/**/*.css` | `blade` | `lang/*.json` |

`ui-lint` и хук `ah-post-edit-ui-lint` маскируют код шаблона по `syntax` (длина и переводы строк сохраняются — номера строк в находках верны), потом проверяют разметку. Несколько языков на экране (`frontend.kind: templates`) — с версии 0.3 (`E19`).

## 5. Как добавить стек

1. Адаптер `scripts/stacks/<id>.mjs` по §1; `checkAdapter` и `tests/unit/adapter-contract.test.mjs` подхватят его сами (`cmd` только из `go`, `gofmt`, `uv`, `php`, `node`/`process.execPath` — список расширяется вместе с тестом).
2. Каркас `templates/backend-<id>/` — паритет поведения с Go (`parity.md`).
3. Профиль `guides/profiles/<id>.md`, строка «как в стеке» в `guides/backend/*`.
4. Реестр каркаса для тестов `tests/skeleton/stacks/<id>.mjs`, фикстуры `tests/check/fixtures/<id>/` (не меньше пяти случаев, обязательно `no-tool`), unit-тест адаптера.
5. `supported.backends` и `roadmap` в `schema/project.schema.json`; задание `stack` в CI харнесса.

Ядро при этом не правится. Нужен новый тип шага — это расширение контракта (новая версия, необязательное поле).

## 6. Поставляемые адаптеры (0.2)

Все три бэкенда кладут каркас в `backend/` проекта, команды выполняются оттуда. Общие требования — `psql` (при `storage: postgres`) и сервис `postgres:16` для CI проекта из `shared.mjs`. Полный текст — в самих файлах адаптеров; здесь — что важно знать без чтения кода.

### 6.1. Сводка

| | Go `go.mjs` | Python `python.mjs` | PHP `php.mjs` |
|---|---|---|---|
| Каркас | `templates/backend-go` (chi, pgx, goose) | `templates/backend-python` (FastAPI, SQLAlchemy синхронный, Alembic, Jinja2) | `templates/backend-php` (Laravel 13, Blade) |
| `detect` | `go.mod` | `pyproject.toml` | `composer.json`, `artisan` |
| Тесты | `foo_test.go` рядом | `app/x/y.py` → `tests/x/test_y.py` | `app/X.php` → `tests/Unit/XTest.php` или `tests/Feature/XTest.php` |
| Lock | `go.sum`, `tools/go.sum` | `uv.lock` | `composer.lock` |
| `deps` | нет | `uv sync --locked` | `node <scripts>/setup/php-setup.mjs --composer`, затем `php .tools/composer.phar install` |
| `format` / `fmt` | `gofmt -l .` / `gofmt -w .` | `ruff format --check .` / `ruff format .` | `pint --test` / `pint` |
| `lint` | `go vet`, golangci-lint | `ruff check .` | `phpstan analyse` (larastan) |
| `types` | `go build ./...` | `mypy app tests` | нет |
| `test` | `go test ./...` (CI `-race`) | `pytest -q` | `phpunit` |
| `build` | `go build -o bin/server` | `python -m compileall` | нет |
| `audit` | govulncheck | pip-audit | `composer audit --locked` |
| `e2e` | `go test -tags e2e ./e2e/...` | `pytest -q e2e` | `phpunit --testsuite E2E` |
| `run.dev` | `go run ./cmd/server` | `python -m app serve` | `php -S 127.0.0.1:8080 -t public server.php` |
| `run.serve(addr)` | env `LISTEN_ADDR`, `INTERNAL_ADDR` | env `LISTEN_ADDR`, `INTERNAL_ADDR` | `php -S host:port -t public server.php` |
| `run.migrate` | `… migrate up\|down\|status` | `python -m app migrate up\|down\|status` | `artisan migrate --force` / `migrate:rollback --step=1` / `migrate:status` |
| `qaUser` / `adminFirst` | `… user create-qa` / `… admin first --login X` | `python -m app user create-qa` / `admin first --login X` | `artisan user:create-qa` / `admin:first --login=X` |
| `ready` | `/readyz`, `on: 'admin'`, порт 9090 | `/readyz`, `on: 'admin'`, порт 9090 | `/internal/readyz`, `on: 'public'`, служебного порта нет |
| `env.generated` | `DATABASE_URL`, `SESSION_SECRET` | `DATABASE_URL`, `SESSION_SECRET` | `DATABASE_URL`, `APP_KEY` (32 байта base64, `base64:`) |
| `doctor` | `go` ≥ 1.26 | `uv` ≥ 0.13 → `python` (probe `uv python find 3.14`, `needs: 'uv'`) | `php` ≥ 8.4 → `php-ext` (probe `php-setup.mjs --check`, `needs: 'php'`) |
| `ci.setup` | `actions/setup-go` по SHA | `astral-sh/setup-uv` по SHA | `shivammathur/setup-php` по SHA |
| `permissions` | `go test/vet/build/run`, `gofmt`, `go tool -modfile=tools/go.mod` | `uv run`, `uv sync` | `phpunit`, `pint`, `phpstan`, `artisan migrate:status`, `route:list`, `make:` |

Python все команды, кроме `deps`, зовёт как `uv run --no-sync …`: окружение ставит только шаг `deps` ровно по `uv.lock`, остальные ничего не докачивают молча. PHP зовёт инструменты как `php vendor/bin/<x>`: путь к обёртке в `cmd` запрещён (без оболочки на Windows не запустится).

### 6.2. Go

- `go tool -modfile=tools/go.mod …` держит golangci-lint и govulncheck в отдельном модуле `backend/tools/go.mod`: версии закреплены, зависимости продукта не засоряются. Первый запуск качает их по `tools/go.sum`; нет сети на самом первом запуске — шаг красный «нет инструмента».
- `toolchainAuto: '1.21'`: Go 1.21+ сам скачает версию из `go.mod`, если `GOTOOLCHAIN` не `local`.
- `parseGovulncheck` читает потоковый JSON: записи `finding` с непустой трассой — реальные уязвимости; ошибка сети (`dial tcp`, `vuln.go.dev`) → `network: false`.

### 6.3. Python

- `doctor`: `uv` (Windows `winget install --id astral-sh.uv -e`, macOS `brew install uv`, Linux `node "{scripts}/setup/uv-install.mjs"` — архив с GitHub Releases со сверкой sha256 в `~/.local/bin`, без `curl | sh`), затем `python` — `uv python install 3.14` на всех ОС.
- Каркас приводит `postgres://…` к `postgresql+psycopg://`; конфиг — модель pydantic со своим загрузчиком `.env` и `../.env`; без `APP_ENV` — выход с кодом 2.
- Два `uvicorn.Server` в одном цикле: публичный и служебный (`/readyz`, `/metrics`).

### 6.4. PHP

- `doctor`: `php` (Windows `winget install --id PHP.PHP.8.5 -e`; macOS `brew install php@8.5` + `brew link --overwrite --force php@8.5`; Linux `apt-get install php-cli php-pgsql …`, в Ubuntu 24.04 штатный PHP 8.3 — нужен `ppa:ondrej/php`), затем `php-ext`: на Windows `node "{scripts}/setup/php-setup.mjs"` создаёт `php.ini` из `php.ini-development` (существующий не затирает, разовая копия `php.ini.ah-backup`), включает `curl`, `fileinfo`, `intl`, `mbstring`, `openssl`, `pdo_pgsql`, `pgsql`, `sodium`, `zip`; `--check` сверяет расширения и `PASSWORD_ARGON2ID`.
- Composer в `doctor` не входит: шаг `deps` кладёт закреплённый `composer.phar` (sha256) в `backend/.tools/` из кеша пользователя или с getcomposer.org.
- Свой `server.php` вместо `artisan serve`; `phpunit` напрямую. `APP_ENV` `dev`/`test`/`prod` → стадии Laravel `local`/`testing`/`production`. `DB::prohibitDestructiveCommands()` вне dev/test.
- `/internal/readyz` и `/internal/metrics` — на публичном адресе за `LoopbackOnly`.

### 6.5. Набросок `vite.mjs` (0.4, не поставляется)

Цель — показать, что фронтенд-адаптер вмещается в контракт без правок ядра; `frontend.kind: vite` отклоняется валидацией (`E8`) с версией дорожной карты. Набросок лежит в `tests/unit/sketches/vite.mjs` и проходит `checkAdapter` в `tests/unit/adapter-contract.test.mjs`. Главное отличие: `npx` и `npm` на Windows — обёртки `.cmd`, поэтому `cmd` — `node` с путём к скрипту пакета (`node node_modules/vite/bin/vite.js`), `run.serve` — `vite preview --host --port`.

Два адаптера в проекте (backend + vite): `ah-check` идёт по обоим, `qa/start-local` поднимает каждый, `root` различает каталоги.

### 6.6. Вывод о вместимости

| Нужда стека | Где живёт | Меняет ядро? |
|---|---|---|
| другая команда / менеджер пакетов | `steps`, `steps.deps`, `run` | нет |
| другой формат тестов / lock | `tests`, `lock`, `notCounted` | нет |
| другая разметка страниц и синтаксис шаблона | `facets.templates` | нет |
| свой аудит и формат вывода | `audit.parse` | нет |
| свой способ запуска на портах, служебный порт или loopback | `run.serve`, `run.ready.on`, `run.adminPort` | нет |
| свой формат секрета (`APP_KEY base64:`) | `env.generated` (объектная форма) | нет |
| свой скрипт установки | `doctor.install` с `{scripts}`, `check: 'probe'`, `needs` | нет |
| несколько адаптеров на проект | `stacks/index.mjs` | нет |
| новый тип шага | **расширение контракта** (необязательное поле, новая версия) | да, обратно совместимо |

# Паритет каркасов Go / Python / PHP

Каркас — стартовый код проекта (`templates/backend-<язык>/` → `backend/` проекта). Все три каркаса дают **одинаковое поведение снаружи**: одни и те же пути, коды ответа, имена переменных среды, ограничения. Различается внутренность. Эталон — Go; Python (FastAPI) и PHP (Laravel 13) проходят те же сценарии поведения (`tests/skeleton/parity/*.json`), выраженные как HTTP-запросы и команды, а не как вызовы кода. Поставляются все три с выпуска 0.2.0.

Обозначения: **✓** — есть так же; **≈** — есть, устроено иначе (замена названа); **➖** — нет, потому что невозможно или бессмысленно на этом стеке (причина названа).

## 1. Поведение снаружи

Маршруты и коды одинаковы у всех: `/healthz` 200; `/login` GET/POST (401 одним телом, 429, 503); `/logout`; `/invite/{token}` (400, 422); `/` (нужен вход); `/static/app.css`. Ошибка API — `{error, message?, request_id}`, заголовок `X-Request-Id`. Без базы (`NO_DATABASE=1`) `/login` → 404. Метки `screen_login`, `login_username`, `login_password`, `login_submit` и набор страниц (`layout`, `login`, `set_password`, `home`, `error`) идентичны; `app.css` совпадает байт в байт.

| Возможность | Go (chi, pgx, goose) | Python (FastAPI, SQLAlchemy, Alembic, uv) | PHP (Laravel 13) |
|---|---|---|---|
| `GET /healthz` — 200, без обращения к базе | ✓ | ✓ | ✓ |
| готовность — 200 с базой, 503 без; **не наружу** | ✓ `/readyz` на служебном порту `127.0.0.1:9090` | ✓ второй `uvicorn.Server` в том же процессе на служебном порту, `/readyz` | ≈ `/internal/readyz` на публичном адресе за middleware `LoopbackOnly` (пускает только loopback без заголовков пересылки, иначе 404) |
| `/metrics` (текст Prometheus) | ✓ полный, на служебном порту | ✓ полный, на служебном порту (текст собирается вручную) | ≈ `/internal/metrics` за `LoopbackOnly`, только счётчик сбоев (файловый кеш) |
| Лимитер 429 | ✓ свой token-bucket | ✓ свой token-bucket | ≈ `throttle` Laravel, кеш `file` |
| Строгий конфиг: нет `APP_ENV` / `DATABASE_URL` → понятный выход; `NO_DATABASE=1` → без базы | ✓ `config.Load`, код 2 | ✓ модель pydantic, свой загрузчик `.env` и `../.env`, код 2 | ✓ `bootstrap/env.php` до старта фреймворка: CLI — код 2, веб — 503 |
| Честные 5xx: ошибка обработчика = 5xx, паника не превращается в 200 | ✓ | ✓ | ✓ |
| Единый формат ошибки API | ✓ | ✓ | ✓ |
| `X-Request-Id` в ответе и журнале | ✓ | ✓ | ✓ middleware `RequestId` |
| Журнал JSON без секретов | ✓ `slog` | ✓ стандартный `logging` со своим JSON-форматтером | ✓ канал JSON Laravel |
| Заголовки безопасности | ✓ | ✓ | ✓ middleware `SecurityHeaders` |

## 2. Данные и миграции

Таблицы `users`, `login_attempts`, `auth_tokens` — один и тот же DDL у всех трёх. `DATABASE_URL`, `TEST_DATABASE_URL`, `QA_DATABASE_URL` — одна строка libpq (`postgres://…?sslmode=disable`); каркас сам приводит её к драйверу (Python → `postgresql+psycopg://`, Laravel понимает `postgres://` и `sslmode`).

| Возможность | Go | Python | PHP |
|---|---|---|---|
| Инструмент миграций | goose | Alembic | миграции Laravel |
| `migrate up` / `status` | `go run ./cmd/server migrate up` / `status` | `uv run --no-sync python -m app migrate up` / `status` | `php artisan migrate --force` / `migrate:status` |
| `migrate down` **только dev/test** | ✓ сервер отказывает вне dev/test | ✓ `app migrate down` отказывает вне dev/test | ✓ `DB::prohibitDestructiveCommands()` вне dev/test |
| Пул соединений явно | ✓ `pgxpool`, `DB_MAX_CONNS` | ✓ `QueuePool`, `DB_MAX_CONNS` | **➖** процесс на запрос, пула нет |
| Запуск без базы (`NO_DATABASE=1`) | ✓ | ✓ | ✓ |
| Тесты с базой (шаг `<id>:testdb`) | ✓ `TEST_DATABASE_URL` | ✓ `TEST_DATABASE_URL` | ✓ `TEST_DATABASE_URL` |

## 3. Процесс и жизненный цикл

| Возможность | Go | Python | PHP |
|---|---|---|---|
| Фоновые задачи с перехватом паники | ✓ `background.Group` | ✓ задачи в lifespan, исключение журналируется и считается, advisory lock | ≈ планировщик + `auth:cleanup` под advisory lock |
| Шлюз параллельных хешей → 503 | ✓ | ✓ семафор | **➖** процесс на запрос: параллелизм ограничивает веб-сервер |
| Плавное завершение | ✓ сигнал → дренаж → закрытие пула | ✓ оба `uvicorn.Server` останавливаются вместе | ≈ делегировано веб-серверу |
| Служебный порт отдельно от публичного | ✓ | ✓ | **➖** один веб-процесс; замена — `LoopbackOnly` (см. §1) |
| Образ | ✓ distroless, не root | ✓ `python:3.14-slim`, uv по digest, не root | ✓ `php:8.5-apache`, composer-этап по digest, `www-data`, порт 8080 |
| Lock-файл | `go.sum` | `uv.lock` | `composer.lock` |

## 4. Безопасность и вход (`guides/auth.md`)

| Возможность | Go | Python | PHP |
|---|---|---|---|
| Хеш пароля | argon2id m=64 МиБ t=3 p=2 | argon2id m=64 МиБ t=3 p=2 (`argon2-cffi`) | argon2id m=64 МиБ t=3 p=1 (`PASSWORD_ARGON2ID`) |
| Сессии в базе | ✓ своя таблица | ✓ своя таблица, как Go | ≈ драйвер `database` Laravel (данные — JSON); абсолютный срок — свой middleware `AbsoluteSessionLifetime` перед `auth` |
| Строка сессии у анонимного запроса | нет (предсессионная cookie) | нет | ≈ **принятое отступление:** Laravel пишет строку в `sessions` и без входа; гостевые запросы (`GET /login`, `/invite/*`, любой `POST`) ограничены по IP (IPv6 — сеть /64) до сессии — `BeforeSession` |
| cookie `sid` / `__Host-sid`: `HttpOnly`, `Secure`, `SameSite=Lax` | ✓ | ✓ | ✓ |
| CSRF привязан к сессии | ✓ нарушение — **403**, поле `_csrf` | ✓ **403**, поле `_csrf` | ✓ **419**, поле `_token` (встроенный middleware) |
| Секрет подписи | `SESSION_SECRET` | `SESSION_SECRET` | `APP_KEY` (`base64:…`, порождает `init-env`) |
| Счётчик неудач по логин+IP, блок после пяти | ✓ таблица `login_attempts` | ✓ таблица | ✓ таблица (`LoginThrottle`: неудача резервируется до сверки пароля, `FOR UPDATE`) |
| Одинаковый ответ 401, выравнивание времени | ✓ | ✓ | ✓ |
| Одноразовые токены приглашения (хеш, срок) | ✓ | ✓ | ✓ |
| CLI пишет ссылку в `secrets/*.txt` | ✓ `server admin first` | ✓ `python -m app admin first` | ✓ `artisan admin:first` |
| Тестовый пользователь QA только dev/test | ✓ | ✓ | ✓ |

## 5. Проверки (`ah-check`)

| Шаг | Go | Python | PHP |
|---|---|---|---|
| deps | — (`go` качает сам) | `uv sync --locked` | `php-setup.mjs --composer` (закреплённый `composer.phar` в `.tools/`) + `composer install` |
| format | `gofmt -l` | `ruff format --check` | `pint --test` |
| lint | `go vet`, golangci-lint (через `tools/go.mod`) | `ruff check` | `phpstan` (larastan) |
| types | `go build` | `mypy` (strict) | **➖** отдельного шага нет: типы покрывает `phpstan` |
| test | `go test` (CI: `-race`) | `pytest` | `phpunit` |
| build | `go build` | `compileall` | **➖** нет сборки |
| audit | `govulncheck` | `pip-audit` | `composer audit` |
| e2e | `go test -tags e2e ./e2e/...` | `pytest e2e` | `phpunit --testsuite E2E` |
| тесты | `_test.go` рядом с кодом | `tests/` зеркалом `app/`, `test_*.py` | `tests/Unit`, `tests/Feature`, `*Test.php` |

## 6. Экран и шаблоны (`frontend.kind: templates`)

| Возможность | Go | Python | PHP |
|---|---|---|---|
| Серверные шаблоны | ✓ `html/template` в `web/templates` | ≈ Jinja2 (autoescape) в `web/templates` | ≈ Blade в `resources/views` |
| Синтаксис для `ui-lint` (`facets.templates.ui.syntax`) | `go` | `jinja` | `blade` |
| Статика | `web/static` | `web/static` | `public/static` |
| Файлы переводов | `web/locales/<язык>.json` | `web/locales/<язык>.json` | `lang/<язык>.json` |
| Метки `data-qa`, `screen_*` | ✓ | ✓ | ✓ |
| Экранирование по умолчанию | ✓ | ✓ | ✓ `{{ }}` |

## 7. Запуск и окружение

| Возможность | Go | Python | PHP |
|---|---|---|---|
| Запуск без make: `run.mjs dev\|deps\|migrate-up\|migrate-down\|test\|check\|admin-first\|qa` | ✓ | ✓ | ✓ |
| Запуск на портах (`run.serve`) | `LISTEN_ADDR` / `INTERNAL_ADDR` | `LISTEN_ADDR` / `INTERNAL_ADDR` | `php -S host:port -t public server.php`; в образе Apache слушает `LISTEN_ADDR` (по умолчанию `127.0.0.1:8080`) |
| Рантайм в `doctor` | Go 1.26+ | `uv` 0.13+, затем Python 3.14 (`uv python install`) | PHP 8.4+ (ставим 8.5), затем расширения (`php-ext`); Composer не ставится |
| `.env` пишет только `init-env` | ✓ | ✓ | ✓ (`APP_KEY` в форме `base64:…`) |
| Хостинг | `vps-ssh` | `vps-ssh` | `vps-ssh`; shared-хостинг **не поддержан** |

## 8. Что не переносится между стеками (сознательно)

| Из Go | Почему не переносится |
|---|---|
| Явный пул соединений | у PHP модель «процесс на запрос», пула нет |
| Отдельный служебный порт | у PHP один веб-процесс; защиту даёт `LoopbackOnly` и (на сервере) запрет на уровне обратного прокси |
| Шлюз параллельных хешей | у PHP параллелизм ограничивает число процессов веб-сервера (`MaxRequestWorkers 16` в образе) |
| `go tool -modfile=tools/go.mod` | нет аналога; версии инструментов закреплены в `uv.lock` / `composer.lock` |

## 9. Как проверять паритет

Сценарии — `tests/skeleton/parity/NN-*.json`, раннер — `tests/skeleton/parity.test.mjs`; каркас поднимается через `run.serve` адаптера, окружение — `APP_ENV=dev` и порождённые секреты (кроме баз).

```json
{
  "name": "вход без CSRF-токена — отказ",
  "db": true,
  "only": ["go", "python", "php"],
  "setup": ["migrate", "qa_user"],
  "server": { "env": {}, "unset": [] },
  "steps": [
    { "request": { "method": "POST", "path": "/login", "on": "public", "form": { "login": "{qa.login}" }, "csrf": false },
      "expect": { "status_by_stack": { "go": 403, "python": 403, "php": 419 } } },
    { "cli": "migrate.down", "env": { "APP_ENV": "prod" }, "expect": { "code": "nonzero", "out_has": "APP_ENV" } }
  ]
}
```

- Шаг-запрос: `request` (`method`, `path` или `path_by_stack`, `on: public|admin|ready`, `headers`, `form`, `csrf`), `repeat`, `save`; ожидание `expect`: `status` или `status_by_stack`, `headers` (`present`, `absent`, `re:…` или точное значение), `location`, `body_has`, `body_lacks`, `json_keys`, `same_body_as`.
- Шаг-команда: `cli` — `migrate.up|migrate.down|migrate.status|qaUser|adminFirst|serve`, `env`, `unset`, `expect: {code: N | 'nonzero', out_has, out_has_by_stack: {стек: [строки]}}` (вывод должен содержать out_has и строки своего стека).
- Подстановки: `{qa.login}`, `{qa.password}` (из `../secrets/qa-user.json`), `{invite.path}` (из `../secrets/first-admin.txt`). Поле CSRF по стеку — `csrf_field_by_stack` либо из реестра `tests/skeleton/stacks/<id>.mjs` (`_csrf` / `_token`).
- `db: false` — запуск с `NO_DATABASE=1`; такие сценарии обязаны проходить локально. `db: true` — свежая база на сценарий от `AH_TEST_PG_URL`; без переменной сценарий пропускается (в CI с `AH_REQUIRE_DB=1` — провал).
- Ожидания, зависящие от стека, помечены `only`, `status_by_stack`, `path_by_stack`, `csrf_field_by_stack`. Сценарий, который проходит на Go и не имеет пары для нового стека, — блокер выпуска этого стека.

Без базы: `/healthz`, готовность, служебное не на публичном порту, `/internal/*` с заголовком пересылки → 404 (только PHP), заголовки безопасности, `X-Request-Id`, `/login` 404, статика, выход без `APP_ENV`. С базой: миграции и отказ `down` в prod, страница входа, CSRF 403/419, одинаковый 401, блок после пяти неудач, вход QA и выход, `/` требует вход, приглашение 422 / повтор 400, отказ `create-qa` в prod, готовность 503 при недоступной базе.

Статический паритет без рантаймов (все ОС) проверяет `tests/skeleton/skeleton.test.mjs`: признаки стека и lock на месте, `app.css` как у Go, страницы и метки `data-qa`, имена `env.defaults` и `env.generated` в `.env.example`, нет запретных путей, `ui-lint` чистый.

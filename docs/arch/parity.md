# Паритет каркасов Go / Python / PHP

Каркас — стартовый код проекта (`templates/backend-<язык>/`). Все каркасы дают **одинаковое поведение снаружи**: одни и те же пути, коды ответа, имена переменных среды, ограничения. Различается внутренность. Эталон — Go (0.1); Python (0.2) и PHP (0.3) обязаны пройти те же тесты поведения (`tests/skeleton`), выраженные как HTTP-сценарии, а не как вызовы кода.

Обозначения: **✓** — есть так же; **≈** — есть, устроено иначе (замена названа); **➖** — нет, потому что невозможно или бессмысленно на этом стеке (причина названа).

## 1. Поведение снаружи

| Возможность | Go (chi, pgx, goose) | Python (FastAPI, Alembic, uv) | PHP (Laravel) |
|---|---|---|---|
| `GET /healthz` — 200, без обращения к базе | ✓ | ✓ | ✓ |
| `/readyz` — 200 с базой, 503 без; **не наружу** | ✓ служебный `127.0.0.1:9090` | ≈ второй процесс uvicorn на служебном порту | ≈ маршрут `/internal/readyz` за middleware «только loopback» (отдельного порта нет: общий сервер `php-apache`) |
| `/metrics` (Prometheus) | ✓ на служебном порту | ✓ на служебном порту | ≈ `/internal/metrics` за loopback-middleware |
| Лимитер запросов 429 (token-bucket по IP) | ✓ собственный | ✓ (slowapi или собственный) | ≈ встроенный `throttle` |
| Строгая конфигурация: нет `APP_ENV` / `DATABASE_URL` → понятный выход; `NO_DATABASE=1` → без базы | ✓ `config.Load` | ≈ `pydantic-settings` (валидация при старте) | ≈ проверка `config()` в провайдере при старте приложения |
| Честные 5xx: ошибка обработчика = 5xx, паника не превращается в 200 | ✓ | ✓ | ✓ (обработчик исключений Laravel не возвращает 200) |
| Единый формат ошибки API | ✓ | ✓ | ✓ |
| Корреляция: `X-Request-Id` в ответе и журнале | ✓ | ✓ | ✓ |
| Журнал структурный (JSON), без секретов | ✓ `slog` | ✓ `structlog` или стандартный `logging` + JSON | ✓ `monolog` JSON-канал |

## 2. Данные и миграции

| Возможность | Go | Python | PHP |
|---|---|---|---|
| Инструмент миграций | goose | Alembic | миграции Laravel |
| `migrate up` / `status` | ✓ `server migrate up` / `status` | ✓ `alembic upgrade head` / `current` | ✓ `artisan migrate` / `migrate:status` |
| `migrate down` **только dev/test** | ✓ сервер отказывает вне dev/test | ✓ обёртка проверяет `APP_ENV` | ✓ обёртка проверяет `APP_ENV` (сырой `migrate:rollback` в prod блокирует `--force`-политика и `ah-guard`) |
| Пул соединений явно | ✓ `pgxpool` с параметрами | ✓ SQLAlchemy async engine с параметрами | ≈ пул даёт PHP-FPM/PDO; постоянные соединения не включаются: **➖ явный пул** (одно соединение на запрос) |
| Запуск без базы (`NO_DATABASE=1`) | ✓ | ✓ | ✓ |
| Тесты с чистой базой | ✓ транзакция/схема на тест | ✓ | ✓ `RefreshDatabase` |

## 3. Процесс и жизненный цикл

| Возможность | Go | Python | PHP |
|---|---|---|---|
| Фоновые задачи с перехватом паники | ✓ `background.Group` | ≈ asyncio-группа (`TaskGroup` + перехват исключений) | ≈ scheduler (`schedule:run`) + очередь `database` (`queue:work`) |
| Плавное завершение (graceful shutdown) | ✓ сигнал → дренаж → закрытие пула | ✓ lifespan FastAPI | ≈ делегировано `php-apache`/`queue:work --stop-when-empty` |
| Служебный порт отдельно от публичного | ✓ | ✓ | **➖** отдельный порт; замена — loopback-middleware (см. выше) |
| Образ | ✓ distroless, непривилегированный пользователь | ✓ slim + непривилегированный пользователь | ✓ `php-apache`, непривилегированный `www-data` |
| Сборка воспроизводима (lock) | `go.sum` | `uv.lock` | `composer.lock` |

## 4. Безопасность и вход (`guides/auth.md`)

| Возможность | Go | Python | PHP |
|---|---|---|---|
| Хеш пароля | argon2id | argon2id (`argon2-cffi`) | **bcrypt** (стоимость ≥ 12) — замена argon2id, т. к. дефолтный драйвер Laravel; допустим argon2id, если расширение PHP собрано с поддержкой |
| Сессии в базе | ✓ своя таблица | ✓ своя таблица | ≈ драйвер сессий `database` |
| cookie: `HttpOnly`, `Secure`, `SameSite=Lax` | ✓ | ✓ | ✓ (`config/session.php`) |
| CSRF привязан к сессии | ✓ нарушение — **403** | ✓ **403** | ✓ **419** (код встроенного middleware) |
| Счётчик неудач по логин+IP | ✓ таблица | ✓ таблица | ≈ `RateLimiter` + таблица блока |
| Одинаковый ответ, выравнивание времени | ✓ | ✓ | ✓ |
| Одноразовые токены приглашения/сброса (хеш, срок) | ✓ | ✓ | ✓ |
| CLI пишет ссылку в `secrets/*.txt` | ✓ `server …` | ✓ `app …` (Typer) | ✓ `artisan …` |
| Тестовый пользователь QA только dev/test | ✓ | ✓ | ✓ |
| Заголовки безопасности | ✓ | ✓ | ✓ |

## 5. Проверки (`ah-check`)

| Шаг | Go | Python | PHP |
|---|---|---|---|
| format | `gofmt -l` | `ruff format --check` | `pint --test` |
| lint | `go vet`, golangci-lint (через `tools/go.mod`) | `ruff check` | `phpstan` |
| types | `go build` | `mypy` (или pyright) | **➖** отдельного шага нет: типы покрывает `phpstan` |
| test | `go test` (CI: `-race`) | `pytest` | `artisan test` |
| build | `go build` + `docker build` в CI | `docker build` | `docker build` |
| audit | `govulncheck` | `pip-audit` | `composer audit` |
| тесты рядом с кодом | `_test.go` | `test_*.py` | `*Test.php` в `tests/` |

## 6. Экран и шаблоны (`frontend.kind: templates`)

| Возможность | Go | Python | PHP |
|---|---|---|---|
| Серверные шаблоны | ✓ `html/template` в `web/templates` | ≈ Jinja2 | ≈ Blade |
| Статика | `web/static` | `static/` | `public/` |
| Файлы переводов | `web/locales/<язык>.json` | то же | `lang/<язык>.json` (Laravel); адаптер `templates` настраивает `l10n.glob` |
| Метки `data-qa`, `screen_*` | ✓ | ✓ | ✓ |
| Экранирование по умолчанию | ✓ автоматическое | ✓ автоэкранирование Jinja включено | ✓ `{{ }}` |

## 7. Запуск и окружение

| Возможность | Go | Python | PHP |
|---|---|---|---|
| Запуск без make: `run.mjs dev\|migrate-up\|migrate-down\|test\|check\|status\|qa` | ✓ | ✓ | ✓ |
| Рантайм в `doctor` | Go (свежий) | `uv` + Python 3.12+ | PHP 8.3+, Composer |
| Установка рантайма | winget / brew / apt | winget / brew / скрипт `uv` | winget / brew / apt |
| `.env` пишет только `init-env` | ✓ | ✓ | ✓ (Laravel читает `.env`, шифрованный `APP_KEY` порождает `init-env`) |
| Хостинг | `vps-ssh` (основной) | `vps-ssh` | `vps-ssh`, **основной сценарий `shared`** |

## 8. Что не переносится между стеками (сознательно)

| Из Go | Почему не переносится |
|---|---|
| `pgxpool` с явными параметрами | у PHP модель «процесс на запрос», пула нет |
| Отдельный служебный порт | у PHP один веб-процесс; безопасность обеспечивает loopback-middleware и (на сервере) запрет на уровне обратного прокси |
| `go tool -modfile=tools/go.mod` | нет аналога; версии линтеров фиксируются в `pyproject`/`composer.json` |

## 9. Как проверять паритет

Один набор HTTP-сценариев `tests/skeleton/parity/*.json` (запрос, ожидаемый код, ожидаемые заголовки) прогоняется против поднятого каркаса любого стека командой `run.mjs dev` + `qa/start-local`. Ожидания, зависящие от стека, помечены полями `only` (`go`, `python`, `php`) или `status_by_stack` (например, CSRF: 403 / 403 / 419). Сценарий, который проходит на Go и не имеет пары для нового стека, — блокер выпуска версии этого стека.

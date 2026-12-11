---
description: Профиль бэкенда на Python (FastAPI, SQLAlchemy, Alembic, Jinja2, uv) — читать первым в любой задаче проекта с backend.language python.
applies_to: ["backend/**"]
---

# Профиль: Python

Один сервис на Python 3.14. Каркас `templates/backend-python/` копируется в `backend/` на шаге 0.3 (скилл `ah-repo`). Пакет называется `app`. Веб — FastAPI с обработчиками `def` (не `async`), база — SQLAlchemy 2 в синхронном режиме с драйвером psycopg 3, миграции — Alembic, страницы — Jinja2 с автоэкранированием. Зависимости и Python ставит `uv`, версии закреплены в `uv.lock`.

## Что читать

| Файл | Когда |
|---|---|
| [../backend/architecture.md](../backend/architecture.md) | всегда |
| [../backend/errors.md](../backend/errors.md) | всегда |
| [../backend/http-handlers.md](../backend/http-handlers.md) | задача трогает адрес, страницу или форму |
| [../backend/sql.md](../backend/sql.md) | задача трогает запросы |
| [../own-db.md](../own-db.md) | `storage.type: postgres` |
| [../auth.md](../auth.md) | `auth` не `none` |

## Раскладка каркаса

```
backend/
  app/__main__.py, cli.py   точка входа и CLI: python -m app serve | migrate up|down|status |
                            admin first --login <логин> | user create-qa; неверный вызов — код 2
  app/settings.py           строгий конфиг (модель pydantic), отказ — код 2
  app/envfile.py            свой загрузчик .env и ../.env
  app/deps.py               сборка зависимостей в одном месте
  app/server.py             публичное и служебное (127.0.0.1:9090) приложения, два uvicorn в одном цикле
  app/httpkit/              respond (Rejection, Fault, формат ошибки), middleware (RequestID, Recover,
                            SecurityHeaders, ClientIP, LimitBody), limiter, health, metrics
  app/db.py                 движок с пулом DB_MAX_CONNS, ping, advisory lock
  app/background.py         Group: фоновые задачи с перехватом исключений
  app/logs.py               журнал JSON в stdout
  app/auth/                 вход, сессии, CSRF, приглашения — по guides/auth.md
  app/web/                  render (Jinja2) и обработчики страниц (при frontend.kind: templates)
  migrations/versions/      миграции Alembic
  web/templates/            шаблоны страниц
  web/static/               стили, скрипты, картинки
  web/locales/              тексты по языкам: <язык>.json
  tests/                    тесты, зеркало app/
  e2e/                      сквозные тесты HTTP
  pyproject.toml, uv.lock   зависимости и настройки ruff, mypy, pytest
```

Новый код продукта кладётся в новый пакет `app/<сущность>/` по [../backend/architecture.md](../backend/architecture.md).

## Команды

Агент запускает только их и показывает вывод:

| Что | Команда |
|---|---|
| поднять продукт локально | `node .harness/scripts/run.mjs dev` |
| миграции вверх / вниз (только dev, test) / статус | `node .harness/scripts/run.mjs migrate-up` · `migrate-down` · `status` |
| тесты | `node .harness/scripts/run.mjs test` |
| сквозные тесты HTTP (шаг 5.1) | `node .harness/scripts/run.mjs test --e2e` |
| форматирование (переписывает файлы) | `node .harness/scripts/run.mjs fmt` |
| проверка целиком | `node .harness/scripts/ah-check.mjs` |

Новая зависимость (`uv add`) — решение человека: агент предлагает пакет и версию, разрешения на `uv add` у него нет.

## Шаги `ah-check` для Python

Все команды — `uv run --no-sync …` из `backend/`.

| Шаг | Что делает | Красный, когда |
|---|---|---|
| `python:deps` | `uv sync --locked` | `uv.lock` расходится с `pyproject.toml`; остальные шаги тогда «не запускался» |
| `python:format` | `ruff format --check .` | хоть один файл не отформатирован → `run.mjs fmt` |
| `python:lint` | `ruff check .` | любое замечание; `# noqa` без причины запрещён |
| `python:types` | `mypy app tests` (строгий режим) | ошибка типов |
| `python:test` | `pytest -q` | падает тест |
| `python:build` | `python -m compileall -q app migrations` | файл не компилируется |
| `python:audit` | `pip-audit`, нужна сеть | уязвимость в зависимости без действующего исключения |

Нет инструмента — шаг красный с именем, а не «пропущен». Нет сети — `python:audit` жёлтый «не проверено»; поставка (шаг 6.2) при этом стоит.

Уязвимость без исправления — исключение в `security-exceptions.yaml`: `id`, `package`, `reason`, `owner`, `added`, `expires` не позже 30 дней. Файл правит человек по слову; агент предлагает строку, `ah-security` отмечает каждое исключение в отчёте.

## Тесты

- `app/orders/service.py` → `tests/orders/test_service.py`. Парность проверяет шаг `pairing`.
- pytest, параметризованные тесты (`pytest.mark.parametrize`); общие заготовки — в `conftest.py`.
- Хранилище в тестах — подставное в памяти (как `tests/auth/memstore.py`) или настоящая тестовая база; один набор поведенческих тестов на оба (`tests/auth/store_suite.py`).
- Время — через подменяемые часы, а не `time.sleep`.
- Тест на найденный баг пишется до правки и сначала падает.
- Сквозные тесты (`backend/e2e/`, шаг 5.1) обычный `pytest -q` не собирает (`testpaths = ["tests"]`); `run.mjs test --e2e` запускает `pytest -q e2e`, адрес продукта — в `E2E_BASE_URL`.

## Что каркас уже даёт — не выбрасывать

| Часть | Какую ошибку закрывает |
|---|---|
| строгий конфиг: нет `APP_ENV` или `DATABASE_URL` (без `NO_DATABASE=1`) — выход с кодом 2 | сервер молча стартует на пустых настройках |
| `/healthz` публично, `/readyz` и `/metrics` только на `127.0.0.1:9090` | служебное торчит наружу; проверка готовности не видит базу |
| `Fault` и слой `Recover` | сбой выглядит успехом, мониторинг слеп |
| `X-Request-Id` в ответе и журнале | сбой нельзя найти в логе |
| лимитер 429 (свой token-bucket) | перебор и наплыв запросов |
| шлюз хеширования паролей → 503 | наплыв входов съедает память (каждый argon2id — 64 МиБ) |
| `background.Group` | исключение в фоне молча убивает задачу |
| `migrate down` отказывает вне dev/test | откат стирает боевые данные |
| `app/auth` | любая самодельная авторизация (`guides/auth.md`) |
| тесты каркаса | правка ломает защиту, и никто не замечает |

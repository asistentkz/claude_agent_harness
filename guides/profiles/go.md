---
description: Профиль бэкенда на Go (chi, pgx, goose) — читать первым в любой задаче проекта с backend.language go.
applies_to: ["backend/**"]
---

# Профиль: Go

Один сервис на Go. Каркас `templates/backend-go/` копируется в `backend/` на шаге 0.3 (скилл `ah-repo`). Модуль называется `product`. Маршрутизатор — chi, база — pgx (пул `pgxpool`), миграции — goose, страницы — `html/template`.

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
  cmd/server/          точка входа и CLI: server, server migrate up|down|status,
                       server admin first --login <логин>, server user create-qa, server token …
  internal/config/     строгий config.Load
  internal/httpx/      формат ошибки, Fault, Reject, JSON, Recover, WithRequestID, лимитер, ClientIP
  internal/server/     Router (публичный) и InternalRouter (служебный 127.0.0.1:9090)
  internal/db/         db.Open: пул с явными параметрами
  internal/auth/       вход, сессии, CSRF, приглашения, служебные токены — по guides/auth.md
  internal/background/ Group: фоновые задачи с перехватом паники
  internal/web/        страницы html/template (при frontend.kind: templates)
  migrations/          *.sql для goose
  web/templates/       шаблоны страниц
  web/static/          стили, скрипты, картинки
  web/locales/         тексты по языкам: <язык>.json
  tools/go.mod         версии golangci-lint и govulncheck
```

Новый код продукта кладётся в новый пакет `internal/<сущность>/` по [../backend/architecture.md](../backend/architecture.md).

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

## Шаги `ah-check` для Go

| Шаг | Что делает | Красный, когда |
|---|---|---|
| `go:format` | `gofmt -l .` | хоть один файл не отформатирован → `run.mjs fmt` |
| `go:lint` | `go vet ./...` и `go tool -modfile=tools/go.mod golangci-lint run ./...` | любое замечание; `//nolint` запрещён |
| `go:types` | `go build ./...` | не собирается |
| `go:test` | `go test ./... -count=1`; в CI с `-race` | падает тест |
| `go:build` | сборка `bin/server` | не собирается бинарь |
| `go:audit` | `govulncheck` через `tools/go.mod`, нужна сеть | уязвимость в вызываемом коде без действующего исключения |

Нет инструмента — шаг красный с именем, а не «пропущен». Нет сети — `go:audit` жёлтый «не проверено»; поставка (шаг 6.2) при этом стоит.

Уязвимость без исправления — исключение в `security-exceptions.yaml`: `id`, `package`, `reason`, `owner`, `added`, `expires` не позже 30 дней. Файл правит человек по слову; агент предлагает строку, `ah-security` отмечает каждое исключение в отчёте.

## Тесты

- `foo.go` → `foo_test.go` рядом. Парность проверяет шаг `pairing`.
- Табличные тесты; `t.Helper()` в помощниках; данные — в `testdata/`.
- Хранилище в тестах — подставное в памяти (как `authtest.NewMemStore`) или настоящая тестовая база; один набор поведенческих тестов на оба.
- Время — через подменяемые часы, а не `time.Sleep`.
- Тест на найденный баг пишется до правки и сначала падает.
- Сквозные тесты (`backend/e2e/`, шаг 5.1) — с первой строкой `//go:build e2e`: обычный
  `go test ./...` (шаг `go:test`) их не собирает, `run.mjs test --e2e` запускает с `-tags e2e`.

## Что каркас уже даёт — не выбрасывать

| Часть | Какую ошибку закрывает |
|---|---|
| строгий конфиг: нет `APP_ENV` или `DATABASE_URL` (без `NO_DATABASE=1`) — выход с кодом 2 | сервер молча стартует на пустых настройках |
| `/healthz` публично, `/readyz` и `/metrics` только на `127.0.0.1:9090` | служебное торчит наружу; проверка готовности не видит базу |
| `httpx.Fault` и `httpx.Recover` | сбой выглядит успехом, мониторинг слеп |
| `X-Request-Id` в ответе и журнале | сбой нельзя найти в логе |
| лимитер 429 | перебор и наплыв запросов |
| `background.Group` | паника в фоне роняет процесс |
| `migrate down` отказывает вне dev/test | откат стирает боевые данные |
| `internal/auth` | любая самодельная авторизация (`guides/auth.md`) |
| тесты каркаса | правка ломает защиту, и никто не замечает |

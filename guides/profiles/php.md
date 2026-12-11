---
description: Профиль бэкенда на PHP (Laravel 13, PostgreSQL, Blade) — читать первым в любой задаче проекта с backend.language php.
applies_to: ["backend/**"]
---

# Профиль: PHP

Один сервис на PHP 8.4 или новее (ставится 8.5). Каркас `templates/backend-php/` копируется в `backend/` на шаге 0.3 (скилл `ah-repo`). Фреймворк — Laravel 13, база — PostgreSQL через Eloquent и построитель запросов, миграции — Laravel, страницы — Blade. Composer в систему не ставится: закреплённый `composer.phar` (со сверкой sha256) кладёт в `backend/.tools/` шаг `deps`, версии пакетов закреплены в `composer.lock`.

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
  artisan                   CLI: migrate, admin:first --login=<логин>, user:create-qa, auth:cleanup
  server.php                запуск через php -S (вместо artisan serve)
  bootstrap/env.php         .env и ../.env, строгий конфиг до старта фреймворка (CLI — код 2, веб — 503)
  bootstrap/app.php         маршруты, промежуточные слои, единый формат ошибок
  config/                   app, auth, database, session, hashing, logging, cache
  app/Support/              Settings (строгий конфиг), Respond (формат ошибки), Faults (сбои и счётчик), Net
  app/Http/Middleware/      RequestId, SecurityHeaders, LoopbackOnly, PrivatePages, AbsoluteSessionLifetime
  app/Http/Controllers/     Health, Internal (/internal/readyz, /internal/metrics), Login, Invite, Home
  app/Auth/                 вход, блок перебора, приглашения, правила паролей — по guides/auth.md
  app/Console/Commands/     AdminFirst, UserCreateQa, AuthCleanup
  app/Models/User.php
  routes/web.php            адреса; routes/console.php — планировщик
  database/migrations/      миграции Laravel
  resources/views/          шаблоны Blade: layout и pages/
  public/static/            стили, скрипты, картинки
  lang/                     тексты по языкам: <язык>.json
  tests/                    Unit, Feature, E2E
  composer.json, composer.lock, phpunit.xml, phpstan.neon, pint.json
```

Новый код продукта кладётся по слоям Laravel с именем сущности: `app/Http/Controllers/OrderController.php`, `app/Orders/` (сервис), модель в `app/Models/` — по [../backend/architecture.md](../backend/architecture.md).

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

Разрешены только узкие команды `artisan`: `migrate:status`, `route:list`, `make:*`. `artisan tinker`, `config:show`, `key:generate`, `env:*` блокирует хук: они показывают или меняют секреты. Новая зависимость (`composer require`) — решение человека.

## Шаги `ah-check` для PHP

Все команды — из `backend/`.

| Шаг | Что делает | Красный, когда |
|---|---|---|
| `php:deps` | закреплённый `composer.phar` в `.tools/`, затем `composer install` по lock | lock расходится, нет сети на первом запуске; остальные шаги тогда «не запускался» |
| `php:format` | `php vendor/bin/pint --test` | хоть один файл не отформатирован → `run.mjs fmt` |
| `php:lint` | `php vendor/bin/phpstan analyse` (Larastan, уровень 7) | любое замечание; уровень не понижать, `@phpstan-ignore` запрещён |
| `php:test` | `php vendor/bin/phpunit` (наборы Unit и Feature) | падает тест |
| `php:audit` | `composer audit --locked`, нужна сеть | уязвимость в зависимости без действующего исключения |

Шагов `types` и `build` у PHP нет: типы проверяет `phpstan`, собирать нечего.

Нет инструмента — шаг красный с именем, а не «пропущен». Нет сети — `php:audit` жёлтый «не проверено»; поставка (шаг 6.2) при этом стоит.

Уязвимость без исправления — исключение в `security-exceptions.yaml`: `id`, `package`, `reason`, `owner`, `added`, `expires` не позже 30 дней. Файл правит человек по слову; агент предлагает строку, `ah-security` отмечает каждое исключение в отчёте.

## Тесты

- `app/Orders/OrderService.php` → `tests/Unit/Orders/OrderServiceTest.php` или `tests/Feature/Orders/OrderServiceTest.php`. Парность проверяет шаг `pairing`.
- Unit — без базы и фреймворка; Feature — через приложение Laravel (запросы, команды, база). Наборы данных — `#[DataProvider]`.
- Тесты с базой наследуют `tests/DatabaseTestCase.php`: схема поднимается миграциями на тестовой базе. Нет базы — пропуск с причиной, не зелёный.
- Время — через подмену часов (`$this->travelTo(...)`), а не `sleep`.
- Тест на найденный баг пишется до правки и сначала падает.
- Сквозные тесты (`backend/tests/E2E/`, шаг 5.1) — отдельный набор `E2E`: обычный `phpunit` его не запускает, `run.mjs test --e2e` запускает `phpunit --testsuite E2E`, адрес продукта — в `E2E_BASE_URL`.

## Что каркас уже даёт — не выбрасывать

| Часть | Какую ошибку закрывает |
|---|---|
| строгий конфиг до старта фреймворка: нет `APP_ENV` или `DATABASE_URL` (без `NO_DATABASE`), с базой — нет `APP_KEY`: CLI код 2, веб 503 | сервер молча стартует на пустых настройках |
| `/healthz` публично, `/internal/readyz` и `/internal/metrics` только с этой машины и без заголовков пересылки (`LoopbackOnly`, иначе 404) | служебное торчит наружу; проверка готовности не видит базу |
| `Respond` и `Faults` | сбой выглядит успехом или выдаёт внутренности, мониторинг слеп |
| `X-Request-Id` в ответе и журнале (`RequestId`) | сбой нельзя найти в логе |
| `throttle:auth-forms` → 429 | перебор и наплыв запросов |
| `auth:cleanup` в планировщике под advisory lock | таблицы входа растут бесконечно; две копии чистят одновременно |
| `migrate down` и разрушающие команды отказывают вне dev/test (`DB::prohibitDestructiveCommands()`) | откат стирает боевые данные |
| `AbsoluteSessionLifetime` | сессия живёт вечно, если человек заходит каждый день |
| `app/Auth` | любая самодельная авторизация (`guides/auth.md`) |
| тесты каркаса | правка ломает защиту, и никто не замечает |

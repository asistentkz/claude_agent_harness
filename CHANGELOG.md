# Журнал версий

## 0.2.0 — 2026-12-11

Сервер на выбор: Go, Python или PHP. Язык выбирает вайбкодер на шаге 0.2; агент объясняет разницу простыми словами и, если предпочтения нет, советует Go. Готовый код в папке — язык по нему. Проверки и тесты у всех трёх обязательны и одинаково строги.

- **Python** — каркас `templates/backend-python/` (FastAPI, SQLAlchemy синхронный, Alembic, Jinja2, uv), адаптер `scripts/stacks/python.mjs`, профиль `guides/profiles/python.md`. Установка: `uv`, затем им же Python 3.14; на Linux — `scripts/setup/uv-install.mjs` (архив со сверкой sha256, без `curl | sh`).
- **PHP** — каркас `templates/backend-php/` (Laravel 13, PHP ≥ 8.4, ставится 8.5), адаптер `scripts/stacks/php.mjs`, профиль `guides/profiles/php.md`. `scripts/setup/php-setup.mjs`: на Windows создаёт `php.ini` и включает расширения (существующий не затирает, копия `php.ini.ah-backup`), проверяет расширения и argon2id, кладёт закреплённый `composer.phar` (sha256) в `backend/.tools/` — Composer в систему не ставится. Сессии — драйвер `database` Laravel, секрет подписи — `APP_KEY`.
- **Паритет каркасов** (`docs/arch/parity.md`): одинаковые маршруты, коды, таблицы, метки `data-qa` и `app.css`; 20 HTTP-сценариев `tests/skeleton/parity/*.json` прогоняются против всех трёх стеков. Отличия названы: PHP — CSRF 419 и поле `_token`, `/internal/*` за `LoopbackOnly` вместо служебного порта, нет пула и шлюза хешей.
- **Контракт стек-адаптера v2** (`docs/arch/stack-adapter.md`): шаг `deps` (красный — остальные шаги стека «не запускался»), `run.serve(addr)`, `run.ready`, `run.adminPort` вместо `adminAddr`, `run.adminFirst`, `steps.e2e` (`run.mjs test --e2e` для любого языка), объектная форма `env.generated` (`APP_KEY` `base64:`), `doctor` с `check: 'probe'` и `needs`, раскладка шаблонов `facets.templates`; `ui-lint` маскирует код шаблона Go, Jinja2 и Blade. `cmd` — только имя exe (`go`, `gofmt`, `uv`, `php`, `node`): обёртки `.bat`/`.cmd`/`vendor/bin` без оболочки на Windows не запускаются. Разрешения команд стека приходят из адаптера, не из шаблона харнесса.
- **Шаг `<язык>:testdb` включён для всех стеков, в том числе в проектах на Go, созданных на 0.1.0**: при `storage: postgres` и известном `TEST_DATABASE_URL` ядро применяет миграции к тестовой базе и гоняет тесты с ней. У существующих Go-проектов тесты с базой (`pgstore_test.go`) начнут идти на самом деле — после обновления харнесса (8.4) они могут покраснеть там, где раньше молча пропускались. В `--ci` без переменной шаг красный; CI проекта получает `TEST_DATABASE_URL` из рендера `ah-check.yml`.
- `run.mjs`: команды `deps` и `admin-first --login`; `deps` ставятся сами перед `dev`, `migrate-*`, `test`.
- `ah-guard`: `php -r` разбирается как встроенный код, `uv run` — как обёртка; блокируются `artisan tinker`, `config:show`, `key:generate`, `env:*`.
- CI харнесса: задания `core` (3 ОС × Node 20/22, без рантаймов), `stack` (3 ОС × Go/Python/PHP; на ubuntu — PostgreSQL, тесты и паритет с базой, вход драйвером QA через Chrome), `install-smoke` (временный проект Python и PHP → `doctor --install` → `doctor` зелёный), `images` (`docker build` трёх каркасов). Переключатели тестов: `AH_ONLY_STACK`, `AH_REQUIRE_STACK`, `AH_REQUIRE_DB`, `AH_TEST_PG_URL`, `AH_TOOLS_PATH_ONLY` (`docs/arch/testing.md`).
- Руководства `guides/backend/*` нейтральны к стеку: принцип и таблица «как в Go / Python / PHP». `guides/auth.md`: argon2id во всех стеках, bcrypt убран.

### Исправлены дефекты 0.1.0

- `doctor --install` на шаге 0.2а звал `node .harness/scripts/setup/pg-install.mjs`, а `.harness/` появляется только на шаге 0.3. Теперь в командах установки подстановка `{scripts}` даёт абсолютный путь `scripts/` работающей копии харнесса.
- `TEST_DATABASE_URL` не задавали ни тест каркаса, ни CI харнесса, ни CI проекта — тесты Go с базой всегда пропускались. Лечение — шаг `<язык>:testdb` и переменная в CI.
- `doctor` находил программу по известным папкам, а проверки и запуск звали голое имя из PATH: старый `php` или `go` в PATH давал разные версии. Теперь папки рантайма, найденные `doctor`, стоят первыми в PATH каждой команды стека (`scripts/lib/tools.mjs`).

### Известные ограничения 0.2

- Обычный хостинг для сайтов (`hosting.kind: shared`) не поддержан ни для одного языка, в том числе PHP: каркас там не проверялся. `validate-manifest` предупреждает (W3).
- Экран на нескольких языках (переводы серверных шаблонов) перенесён на 0.3 (E19).
- Сценарии и тесты харнесса с базой данных (тесты каркасов с `TEST_DATABASE_URL`, паритет с базой, вход драйвером QA) проверяются только в CI на Linux; на Windows и macOS идут сценарии без базы.
- Установка на Ubuntu 24.04: штатный PHP — 8.3, нужен `ppa:ondrej/php` (пакеты `php8.5-*`); команды macOS и Linux помечены «сверить», пока их не подтвердит `install-smoke`.
- Ограничения 0.1 из раздела ниже, если не сказано обратное, действуют.

## 0.1.0 — 2026-12-10

Первая версия харнесса. Журнал ведётся с неё; предыстория не переносится.

- Ядро: манифест `project.yaml` (`schema/project.schema.json`, `validate-manifest`), доска `00-status.md` с единственным писателем `status-mark`, единая проверка `ah-check` с шагами стека и общими шагами (секреты, парность тестов, размер изменения, правила, переводы, разметка, ссылки).
- Стек: бэкенд Go (адаптер `scripts/stacks/go.mjs`), `frontend: none | templates` (фасет `templates.mjs`). Python, PHP, Vite и фигма-поверхность — в контрактах, отклоняются валидацией с версией дорожной карты.
- Хуки: `ah-guard` (защищённые файлы, push в main, обход проверок), стоп-хуки `ah-stop-check`, `ah-stop-prostymi-slovami`, `ah-stop-ritorika`, `ah-post-edit-ui-lint`.
- Установщик `install.ps1` / `install.sh` → `scripts/install.mjs`, синхронизация в проект `sync-to-project`, осмотр `doctor`, `.env` только через `init-env`.
- QA через экран по меткам `data-qa`, ловушка честности, карта продукта, согласие робота с человеком.
- Трассировка происхождения файлов: `trace.json`, `TRACE.md`, `scripts/dev/trace-check.mjs`; проверка чистоты `scripts/dev/check-clean.mjs`.
- `SHEMA.html` — весь путь одной страницей.
- Происхождение: скрипты и процессы переработаны из предыдущего кита вайбкодера (0.17.1) и конвейера дизайна; имена и тексты заказчика вычищены (`docs/arch/names.md`).

### Известные ограничения 0.1

- Хук защиты не разбирает команды внутри `bash -c`, `sh -c`, `pwsh -Command`, `eval`, `cmd /c`.
- Рекурсивный поиск по корню проекта (`grep -r .`, `rg -uu`, `tar … .`, `Get-ChildItem -Recurse`) может прочитать `.env` и `secrets/`. Такие команды идут через окно «разрешить?» — не разрешай их вслепую.
- Не блокируются `git rm`, `git mv`, `find -delete`, `cmd /c rmdir` по защищённым папкам.
- `git config` с `include.path`, `core.pager`, `core.editor`, `credential.helper` не блокируется.
- Ключи `id_rsa`, `id_ed25519`, `service-account*.json` хук не защищает; `id_rsa` нет в шаблоне `.gitignore` проекта.
- Перед коммитом вызывается `gitleaks protect --staged`: в gitleaks 8.19+ команда устарела, но работает.
- Защита от одновременных неудачных входов (`PGStore.RecordFailure`) не проверялась на живом PostgreSQL.
- CI на ubuntu и macOS ещё не гонялся: первый прогон будет после публикации репозитория.
- Grep с широким образцом блокируется, если в проекте лежит файл-ключ. Это ложная блокировка в пользу безопасности.

### Исправлено перед выпуском

- Версия Go в каркасе поднята до go1.26.12: закрыты уязвимости стандартной библиотеки GO-2026-7037, GO-2026-7039, GO-2026-7052.
- Проверка секретов больше не срабатывает ложно на метках полей (`login_password`).
- Тест выравнивания времени входа устойчив к нагрузке: замеры чередуются, до 3 попыток.

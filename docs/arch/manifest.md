# Манифест `project.yaml`

Манифест — паспорт проекта в его корне. Источник правды для стека, хостинга, приёмки, языков, заказчика и приватности. По нему определяют корень проекта (`findProjectRoot`), хуки отличают свой проект от чужого, `sync-to-project` настраивает проект, `status-mark apply-manifest` проставляет `➖` на доске.

Формальная схема — `schema/project.schema.json` (JSON Schema draft 2020-12, YAML читается как JSON-совместимый). Схема описывает форму; перекрёстные правила (§3) исполняет `validate-manifest.mjs`: JSON Schema для них неудобна, а сообщение человеку нужно простое.

**Маркер:** первая значимая строка `harness: agent-harness`. Файл без неё — не проект харнесса; хуки выходят с кодом 0 и ничего не делают.

## 1. Схема поля за полем

Обозначения: **O** — обязательно; **У** — обязательно при условии; **—** — необязательно.

### Корень

| Поле | Тип | Значения | Обяз. | Условие / смысл |
|---|---|---|---|---|
| `schema_version` | int | `1` | O | версия формата манифеста (§4) |
| `harness` | string | const `agent-harness` | O | маркер проекта |
| `id` | string | `^[a-z][a-z0-9-]{1,38}$` | O | слаг; имя папки, репо, префикс служебных имён |
| `name` | string | 1–80 | O | название для людей |
| `description` | string | 10–400 | O | что делает сервис, одним абзацем |
| `owner` | object | | O | вайбкодер: ведёт проект |
| `owner.name` | string | | O | |
| `owner.contact` | string | почта или мессенджер | O | |
| `owner.backup` | object `{name, contact}` | | — | кто подхватит, если владелец недоступен |
| `repo` | string (url) | `https://github.com/<org>/<repo>` | O | с 0.3 заполняется; до 0.3 допускается пустая строка только при `status` фазы 0 |
| `kit` | string | `mvp` \| `full` | O | набор правил: `mvp` — минимальный (пропуски 1.3, 3.3–3.6, 5.6) |
| `scope` | string | `zadacha` \| `produkt` | O | `zadacha` — одна функция, один вариант макета, пакет приёмки; `produkt` — полный маршрут |

### Стек

| Поле | Тип | Значения | Обяз. | Условие |
|---|---|---|---|---|
| `backend` | object | | O | |
| `backend.language` | string | `go` \| `python` \| `php` | O | с 0.2 поставляются все три (каркасы `templates/backend-<язык>/`). Выбирает вайбкодер на шаге 0.2 (`process/01-start.md` §2). Фреймворк не вводится — выводится: go → chi, python → fastapi, php → laravel |
| `frontend` | object | | O | |
| `frontend.kind` | string | `none` \| `templates` \| `vite` | O | поставляются `none`, `templates`; `vite` — с 0.4 (§3.3) |
| `frontend.framework` | string | `react` \| `vue` \| `svelte` | У | только при `kind: vite`; иначе запрещено |
| `frontend.ui_types` | array | элементы `admin` \| `dashboard` \| `client-app` \| `landing`; ≥ 1; уникальные | У | при `kind ≠ none`; при `none` — запрещено |
| `frontend.design_system` | object `{id, version}` | | У | при `kind ≠ none`; `id` и `version` — из `schema/design-systems.json` |
| `design` | object | | У | при `kind ≠ none` |
| `design.surface` | string | `html` \| `figma` | У | в 0.1 поставляется `html` |
| `storage` | object | | O | |
| `storage.type` | string | `none` \| `postgres` | O | |
| `storage.country` | string | ISO 3166-1 alpha-2 | У | при `postgres`: где физически лежат данные |
| `auth` | string | `none` \| `own-accounts` \| `service-token` | O | `own-accounts` — вход людей, `guides/auth.md`; `service-token` — вызов служебным токеном (`guides/auth.md`, раздел «Служебный токен») |
| `languages` | array of string | коды BCP 47 (`ru`, `en`, …); ≥ 1; уникальные | O | первый — основной; единственный источник языков проекта |
| `external` | array of object `{name, purpose, data}` | | — | внешние сервисы: имя, зачем, какие данные туда уходят |

### Люди и приёмка

| Поле | Тип | Значения | Обяз. | Условие |
|---|---|---|---|---|
| `customer` | object `{name, contact}` | | O | для кого делается; может совпадать с владельцем |
| `acceptor` | object | | O | кто принимает |
| `acceptor.name`, `acceptor.contact` | string | | O | |
| `acceptor.role` | string | свободный текст | O | |
| `acceptor.self` | bool | | — | `true` — приёмщик и автор один человек. По умолчанию `false` |

### Хостинг

| Поле | Тип | Значения | Обяз. | Условие |
|---|---|---|---|---|
| `hosting` | object | | O | |
| `hosting.kind` | string | `vps-ssh` \| `paas` \| `shared` \| `local-demo` \| `undecided` | O | |
| `hosting.acceptance` | string | `local-demo` \| `server` | O | где человек принимает продукт |
| `hosts` | object `{test, prod}` | https-URL | У | с фазы 7: `hosting.kind ∈ {vps-ssh, paas, shared}`; хотя бы `prod`. При `local-demo` и `undecided` отсутствует |

### Приватность

| Поле | Тип | Значения | Обяз. | Условие |
|---|---|---|---|---|
| `privacy` | object | | У | при `storage.type ≠ none` |
| `privacy.fields` | array of string | перечень персональных полей | У | может быть пустым, если их нет (тогда `purpose` объясняет) |
| `privacy.purpose` | string | | У | зачем собираются |
| `privacy.storage_country` | string | ISO alpha-2 | У | совпадает с `storage.country`, иначе ошибка |
| `privacy.law` | string | `kz` \| `ru` \| `eu` \| `other` \| `none` | У | какой закон о персональных данных применим |
| `privacy.retention` | string | `30d` \| `1y` \| `until-deletion` \| свободный текст | У | срок хранения |
| `privacy.children_data` | bool | | У | собираются ли данные детей |

### QA и правила

| Поле | Тип | Обяз. | Смысл |
|---|---|---|---|
| `qa.sostoyaniya` | array of string | — | состояния экрана для проверки (`pustoy`, `oshibka`, `dlinnyy` и др.); по умолчанию — набор из пакета правил |
| `qa.login_path` | string | У | при `auth: own-accounts` и `frontend.kind ≠ none`: путь страницы входа (`/login`) |
| `rules` | map `<rule-id> → {status, note?}` | — | `status`: `todo` \| `done` \| `exempt`. Только правила, чей `applies_when` из `rules-index.json` выполнен для этого манифеста; лишний ключ — ошибка. `exempt` допустим только при `exempt_allowed: true` и требует `note` |

Пример минимального проекта (бот без экрана):

```yaml
schema_version: 1
harness: agent-harness
id: remind-bot
name: Напоминалка
description: Бот присылает напоминания по расписанию из таблицы.
owner: { name: Иван, contact: ivan@example.org }
repo: https://github.com/example/remind-bot
kit: mvp
scope: zadacha
backend: { language: go }
frontend: { kind: none }
storage: { type: none }
auth: service-token
languages: [ru]
customer: { name: Иван, contact: ivan@example.org }
acceptor: { name: Иван, contact: ivan@example.org, role: заказчик, self: true }
hosting: { kind: local-demo, acceptance: local-demo }
```

## 2. Производные значения (не пишутся в манифест)

| Откуда | Что выводится | Кем используется |
|---|---|---|
| `backend.language` | адаптер `scripts/stacks/<language>.mjs`, фреймворк, профиль `guides/profiles/<language>.md`, каркас `templates/backend-<language>/` | `ah-check`, `doctor`, `sync-to-project`, `run` |
| `frontend.kind` | адаптер-фасет (`templates.mjs`, `vite.mjs`) | `ui-lint`, `qa/*`, `ah-check` |
| `len(languages) == 1` | шаг `l10n-parity` пропускается | `ah-check` |
| `frontend.kind == none` | `➖` для фазы 2, 3.5–3.6, 5.3–5.3б | `status-mark apply-manifest` |
| `hosting.kind == local-demo` | `➖` для фазы 7 | то же |
| `storage.type == none` | нет `DATABASE_URL`, запуск с `NO_DATABASE=1`, нет миграций | `init-env`, `run`, адаптер |
| `scope`, `kit` | таблица §4 `board.md` | доска |

## 3. Перекрёстная проверка (`validate-manifest.mjs`)

Три уровня: **ошибка** (exit 1, красный), **предупреждение** (exit 0, `[warn]`; с `--strict` тоже exit 1), **информация**. Каждая ошибка — одно предложение на языке вайбкодера с указанием поля и что сделать.

### 3.1. Ошибки

| # | Правило | Сообщение (суть) |
|---|---|---|
| E1 | Нет `harness: agent-harness` или значение иное | «Это не проект харнесса» |
| E2 | Нарушена форма по схеме (тип, enum, pattern, обязательность) | «Поле X: ожидалось …» |
| E3 | `auth: own-accounts` и `storage.type: none` | «Вход по логину требует базы: поставь `storage.type: postgres`» |
| E4 | `frontend.kind ≠ none` и нет `ui_types` / `design_system` / `design.surface` | «Для проекта с экраном нужны типы экранов, дизайн-система и поверхность» |
| E5 | `frontend.kind == none` и есть `ui_types`/`design_system`/`design` | «Экрана нет — убери поля дизайна» |
| E6 | `design_system.id`/`version` нет в `schema/design-systems.json` | «Такой дизайн-системы нет в каталоге» |
| E7 | **Матрица:** `ui_types` ⊄ `design_systems[id].ui_types` | «Дизайн-система X не покрывает тип экрана Y» |
| E8 | Стек вне поставки текущей версии: `backend.language ∉ SUPPORTED_BACKENDS`, `frontend.kind ∉ SUPPORTED_FRONTENDS`, `design.surface ∉ SUPPORTED_SURFACES` (в 0.2: `go`, `python`, `php`; `none`, `templates`; `html`) | «Этот стек появится в версии N (дорожная карта). Сейчас доступно: …» |
| E9 | `hosting.kind: shared` и `backend.language ≠ php` | «Общий хостинг тянет только PHP» |
| E10 | `hosting.kind ∈ {vps-ssh, paas, shared}` на шаге ≥ 7.0 и нет `hosts.prod` | «Назови боевой адрес» |
| E11 | `hosts.*` не https | |
| E12 | `storage.type ≠ none` и нет `privacy` / `storage.country` | «Хранишь данные — заполни приватность» |
| E13 | `privacy.storage_country ≠ storage.country` | |
| E14 | `frontend.framework` при `kind ≠ vite`; `vite` без `framework` | |
| E15 | `rules`: ключ не из `rules-index.json`; ключ не применим (`applies_when` ложно); `exempt` у правила с `exempt_allowed: false`; `exempt` без `note` | |
| E16 | `hosting.acceptance: server` и `hosting.kind ∈ {local-demo, undecided}` | «Принимать на сервере, которого нет» |
| E17 | `qa.login_path` отсутствует при `own-accounts` и экране | |
| E18 | Профиль документа: `profil.md` содержит поля `languages`, `customer`, `acceptor` (критерий 14) | «Это поле живёт только в project.yaml» |
| E19 | `frontend.kind: templates` и `len(languages) > 1` (переводов шаблонов пока нет; версия — `x-harness.roadmap.translations.templates`, сейчас 0.3) | «Несколько языков на экране появятся в версии 0.3 — поддержка переводов шаблонов. Оставь один язык» |

### 3.2. Предупреждения

| # | Правило |
|---|---|
| W1 | `acceptor.name == owner.name` (или контакты совпадают) при `acceptor.self` не `true` → «приёмщик совпадает с автором: поставь `self: true`, чтобы это было видно в отчёте» |
| W2 | `acceptor.self: true` → «Приёмщик = автор: шаг 5.6 будет пропущен, согласие с роботом не проверено» |
| W3 | `hosting.kind: paas` или `shared` → «ограничения хостинга описываются в версии 0.3 (`guides/hosting.md`)». Shared-хостинг в 0.2 не поддержан ни для одного стека: правило E9 пропускает только PHP, но каркас под shared не проверялся |
| W4 | `hosting.kind: undecided` на шаге ≥ 6.2 |
| W5 | `owner.backup` не задан при `scope: produkt` |
| W6 | `privacy.children_data: true` → «нужна отдельная проверка согласий» |
| W7 | `kit: mvp` и `scope: produkt` |

### 3.3. Стек вне поставки

Схема перечисляет **все** значения (чтобы манифест не менялся между версиями), а `validate-manifest` сверяет с константами `SUPPORTED_*` из `schema/project.schema.json` (`x-harness.supported`). Добавление стека (в 0.2 — Python и PHP, в 0.4 — Vite) — правка этих констант, адаптера и каркаса; формат манифеста не меняется (критерий вместимости контракта).

### 3.4. Режимы

```
validate-manifest [путь]           # человеку: список ошибок и предупреждений
validate-manifest --json           # машине: {ok, errors[], warnings[]}
validate-manifest --strict         # warn тоже красные
validate-manifest --phase <шаг>    # включает правила, зависящие от шага (E10, W4)
```

## 4. Миграция `schema_version`

- Текущая: `1`. Поле только растёт; сравнивается с `x-harness.schema_version` схемы харнесса.
- Манифест **новее** харнесса (`N > поддерживаемой`): ошибка «обнови харнесс» (шаг 8.4); `ah-check` останавливается.
- Манифест **старее**: `validate-manifest` предлагает `--migrate`; миграции — цепочка функций `scripts/lib/manifest-migrations.mjs` `v1→v2→…`, каждая чистая (объект → объект) с тестом «до/после» в `tests/manifest/migrations/`. Миграция пишет резервную копию `project.yaml.bak-<время>` и **не** трогает комментарии (изменяет через yaml-документ с сохранением).
- Правила эволюции без повышения версии: добавление необязательного поля, добавление значения enum. С повышением: удаление или переименование поля, ужесточение обязательности, смена типа.
- `schema_version` харнесса 0.1.0 = 1. Версия не равна `KIT_VERSION`.

## 5. Фикстуры манифеста (12)

Лежат в `tests/manifest/fixtures/<имя>.yaml` с рядом `<имя>.expect.json` `{ok, errors:[кодыE], warnings:[кодыW]}`. Тест `tests/manifest/manifest.test.mjs` перебирает все пары.

| # | Файл | Суть | Ожидание |
|---|---|---|---|
| 1 | `valid-bot-minimal` | Go, `frontend none`, `storage none`, `auth service-token`, `local-demo` (пример выше, `self: true` ⇒ W2) | ok, warn W2 |
| 2 | `valid-api-postgres-token` | Go, `none`, `postgres` + `privacy`, `service-token`, `vps-ssh`, `hosts.prod`, приёмщик ≠ автор | ok, warn нет |
| 3 | `valid-templates-admin-accounts` | Go, `templates`, `ui_types [admin]`, `design_system ah-base`, `html`, `postgres`, `own-accounts`, `qa.login_path`, `vps-ssh`, `hosts` | ok |
| 4 | `valid-produkt-multi` | `produkt`, `full`, `ui_types [admin, dashboard, client-app]`, `languages [ru]` (экран на нескольких языках — E19 до 0.3), `owner.backup`, `external` | ok |
| 5 | `valid-self-acceptor-implicit` | приёмщик совпадает с владельцем, `self` не задан | ok, warn W1 |
| 6 | `valid-hosting-undecided` | `hosting.kind undecided`, `acceptance local-demo`, без `hosts` | ok, warn нет (W4 только с `--phase 6.2`) |
| 7 | `invalid-bad-harness` | `harness: other` | E1 |
| 8 | `invalid-accounts-no-postgres` | `auth own-accounts`, `storage none` | E3 |
| 9 | `valid-python-api-postgres` | Python, `none`, `postgres` + `privacy`, `service-token`, `vps-ssh`, приёмка на сервере | ok, warn нет |
| 10 | `valid-php-templates-accounts` | PHP, `templates`, `ui_types [admin]`, `ah-base`, `html`, `postgres`, `own-accounts`, `vps-ssh` | ok, warn нет |
| 11 | `invalid-vite-out-of-scope` | `frontend.kind vite`, `framework react` | E8 (текст указывает версию 0.4) |
| 12 | `invalid-templates-no-design` | `templates` без `ui_types`/`design_system` | E4 |
| 13 | `invalid-postgres-no-privacy` | `postgres` без `privacy` | E12 |

Остальные случаи (shared + Go → E9, несовпадение матрицы E7, `rules` с неприменимым ключом E15, E10, E13, E16–E19; несколько языков при `frontend.kind: none` — валидно, языки влияют только на документы) — табличные юнит-тесты `tests/manifest/cases.test.mjs` на объектах в коде, без файлов. Фикстуры 1–6 дополнительно проходят `ah-check` в `tests/skeleton` как «манифест валиден, каркас по нему собирается» там, где это применимо (1–3).

# Имена: старое → новое

Источники в тексте: **K** — кит предыдущего проекта (0.17.1), **D** — конвейер дизайна (`dp-*`), **C** — общий конфиг Claude Code. Это единственный файл (вместе с `acceptance.md` и `testing.md`), где старые имена допустимы: он в `tests/clean/allow.json`.

Запрещённые имена папок (глобальный хук блокирует запись): `contracts`, `standards`, `integration`, `access`. В новом репо не используются нигде — ни как папка проекта, ни как папка харнесса, ни в путях внутри документов.

## 1. Идентификаторы

| Старое | Новое | Где |
|---|---|---|
| `miniapp.yaml` | `project.yaml` | манифест проекта; маркер `harness: agent-harness` |
| поле `track` (webview/native/standalone) | удалено | трека нет: проекты независимы |
| `stack` (go-module и т.п.) | `backend.language` + `frontend.kind` | см. `manifest.md` |
| `contracts/miniapp.schema.json` | `schema/project.schema.json` | |
| `contracts/rules-index.json` | `schema/rules-index.json` | |
| `contracts/RULES.md` | `schema/RULES.md` | |
| `contracts/api/` | удалено | внутренний API заказчика |
| — | `schema/artifacts.json`, `schema/design-systems.json`, `schema/security-exceptions.schema.json` | новые |
| `standards/` | `guides/` | тексты пишутся заново, короче |
| `standards/own-db.md` | `guides/own-db.md` | |
| `standards/backend/*` | `guides/backend/*` | |
| `standards/profiles/go-module.md`, `go-lite.md` | `guides/profiles/go.md` | один профиль |
| — | `guides/profiles/python.md`, `guides/profiles/php.md` | новые с 0.2, по образцу `go.md` |
| `standards/profiles/flutter-app.md`, `standards/frontend/*` | удалено | заменено профилями 0.4 |
| `.vibekit/` (копия кита в проекте) | `.harness/` | |
| — | `.harness-pack/` | пакет контекста (`context-pack.mjs`) |
| `VIBEKIT_HOME` | `AGENT_HARNESS_HOME` | |
| `VIBEKIT_STRICT_STOP` | `AGENT_HARNESS_STRICT_STOP` | |
| `~/.claude/vibekit.json` | `~/.claude/agent-harness.json` `{home, version}` | указатель |
| `~/.claude/vibekit/hooks/` | `~/.claude/agent-harness/hooks/` | |
| `KIT_VERSION` 0.17.1 | `KIT_VERSION` 0.1.0 | |
| `kit: mvp \| full` | `kit: mvp \| full` | поле сохранено |
| `scope: produkt \| zadacha` | то же | |
| `findProjectRoot()` ищет `miniapp.yaml` | ищет `project.yaml` со строкой `harness: agent-harness` | |
| `Makefile` | нет | запуск через `node .harness/scripts/run.mjs` |
| `.github/workflows/*` проекта: `vc-check.yml` | `ah-check.yml` (рендерится `sync-to-project`) | |
| `_lovushka.json` | остаётся (`qa/_lovushka.json`) | ловушка честности |

## 2. Скиллы

| Старое | Новое | Замечание |
|---|---|---|
| `vc-flow` | `ah-flow` | точка входа, печать доски |
| `vc-start` | `ah-start` | шаги 0.1–0.4 |
| `vc-doctor` | `ah-doctor` | |
| `vc-repo` | `ah-repo` | шаг 0.3 |
| `vc-prep` | `ah-prep` | прогон фаз 0–3 |
| `vc-brief` + `dp-brief` | `ah-brief` | метод `dp-brief` для проектов с экраном |
| `dp-catalog` | `ah-catalog` | каталог дизайн-системы |
| `dp-figma` | `ah-figma` | в 0.1 только проверка «MVP — html» |
| `dp-spec` | `ah-spec` | ТЗ дизайнера |
| `dp-draw`, `vc-draw` | `ah-draw` | |
| `dp-verify` | `ah-design-verify` | режимы spec / maket / review (2.4, 2.6, 2.7) через агента `ah-design-verifier`; бизнес-ТЗ (1.3) — агент `ah-verifier` режим brief |
| `dp-flow` | растворён в `ah-flow` | |
| `dp-handoff` | `ah-design-handoff` | только переезд 2.9 (`design/maket-itog.html`); сдачи в трекер заказчика нет, поставка — 6.2–6.3 |
| `vc-tz` | `ah-tz` | |
| `vc-spec` | растворён в `ah-spec` | экранная спека K = ТЗ дизайнера |
| `vc-task` | `ah-task` | |
| `vc-build` | `ah-build` | |
| `vc-check` | `ah-check` | |
| `vc-qa` | `ah-qa` | |
| `vc-handoff` | `ah-handoff` | документация и поставка; без передачи инженеру заказчика |
| `vc-server` | `ah-server` | |
| `vc-push` | `ah-push` | только по слову человека |
| `vc-figma` | `ah-figma` | |
| `vc-code-optimizer` | `ah-code-optimizer` | |
| `vc-db-optimizer` | `ah-db-optimizer` | |

## 3. Агенты

| Старое | Новое |
|---|---|
| `docs-scout`, `dp-scout` | `ah-scout` |
| `vc-verifier` | `ah-verifier` (режимы brief, sverka, plan) |
| `dp-verifier` | `ah-design-verifier` (режимы spec, maket, review) |
| `vc-reviewer` | `ah-reviewer` |
| `vc-security` | `ah-security` (режимы task и product) |
| `qa-scenarist` | `ah-qa-scenarist` |
| `qa-judge` | `ah-qa-judge` |
| `qa-second-judge` | `ah-qa-second-judge` |

## 4. Хуки и стиль

| Старое | Новое |
|---|---|
| `hooks/pre-tool-use-guard.mjs` | `hooks/ah-guard.mjs` |
| `hooks/stop-vc-check.mjs` | `hooks/ah-stop-check.mjs` — замена, не 1:1: быстрая проверка `ah-check --fast` (manifest, ui, l10n; аналог «манифест, стили, переводы» из `vc-check`) блокирует остановку кодом 2 один раз всегда, без переменной; плюс проверка «▶ без «Передачи»», которая блокирует только при `AGENT_HARNESS_STRICT_STOP=1` |
| `hooks/stop-prostymi-slovami.mjs` | `hooks/ah-stop-prostymi-slovami.mjs` |
| `hooks/stop-ritorika.mjs` | `hooks/ah-stop-ritorika.mjs` |
| `hooks/post-edit-token-lint.mjs` | `hooks/ah-post-edit-ui-lint.mjs` (проверка `data-qa`, дизайн-токенов) |
| `hooks/pre-commit-gitleaks` | `hooks/pre-commit-gitleaks` (копия в проект: `.harness/hooks/pre-commit-gitleaks`) |
| `hooks/settings.json` | `hooks/settings.template.json` |
| `output-styles/prostymi-slovami.md` | `output-styles/ah-prostymi-slovami.md` |
| `output-styles/plain-first.md` (C) | не переносится |

## 5. Скрипты

| Старое | Новое |
|---|---|
| `lib.mjs` | `scripts/lib/` (папка модулей) |
| `vc-check.mjs` | `ah-check.mjs` + `check/steps.mjs`, `check/audit.mjs` |
| `validate-manifest.mjs` | `validate-manifest.mjs` |
| `doctor.mjs` | `doctor.mjs` (+ `setup/fresh-env.mjs`, `setup/pg-install.mjs`) |
| `sync-to-project.mjs` | `sync-to-project.mjs` |
| `init-db-secret.mjs` | `init-env.mjs` — единственный писатель `.env` |
| `status-print.mjs` | `status-print.mjs`; запись — новый `status-mark.mjs` |
| `token-lint.mjs` | `ui-lint.mjs` |
| `l10n-parity.mjs` | `l10n-parity.mjs` (шаг пропускается при одном языке) |
| `test-pairing.mjs`, `secret-scan.mjs`, `context-pack.mjs`, `run-log.mjs`, `check-links.mjs` | те же имена |
| `brief-page.mjs` | `paket-page.mjs` |
| `qa-run.mjs`, `qa-report.mjs`, `qa-map.mjs`, `qa-kresty.mjs`, `qa-tochnost.mjs` | те же имена |
| `qa/driver.mjs`, `qa/invariants.mjs`, `qa/plan-check.mjs`, `qa/poisk.mjs` | те же; добавлены `qa/start-local.mjs`, `qa/login.mjs` |
| `kit-day.mjs` | удалён |
| `gen-catalog`, `gen-docs-slice`, `gen-shots`, `sync-uikit`, `contract-probe` | удалены |
| — | `install.mjs`, `run.mjs`, `stacks/*`, `dev/*` — новые |
| `docs-slice/`, `catalog/`, `catalog-shots/`, `our-side/`, `webview-harness/`, `SHEMA.html` | удалены |

## 6. Процессы (`process/`)

| Старое | Новое | Замечание |
|---|---|---|
| `00-flow.md`, `01-start.md`, `02-brief.md`, `03-design.md`, `04-tz.md`, `05-task.md`, `06-qa.md`, `07-handoff.md`, `08-lifecycle.md`, `09-server.md`, `10-build.md`, `11-sekrety.md`, `13-prep.md`, `escalation.md`, `priyomka.md`, `status-board.md` | те же имена | переписаны под новую доску |
| `06-qa-pervyy-raz.md` | `06-qa-pervyy-raz.md` | отдельный файл: первый прогон QA |
| `12-vstraivanie.md` | удалён | встраивания нет |
| `mvp/process/k-zhivym.md` | `mvp/process/k-zhivym.md` | «живые» — все, кроме заказчика |

## 7. Соответствие номеров шагов

### 7.1. Кит K (фаза 2) → новая доска

| Старый шаг K | Новый | Примечание |
|---|---|---|
| 2.1 Экранная спека | растворён в 2.3 | отдельной экранной спеки нет |
| 2.2 Проверка спеки | растворён в 2.4 | |
| 2.3 ТЗ для дизайнера | 2.3 | |
| 2.4 Проверка ТЗ для дизайнера | 2.4 | |
| 2.5 Поверхность готова | 2.2 | порядок: каталог (2.1), затем поверхность |
| 2.6 Отрисовка | 2.5 | |
| 2.7 Проверка макетов против ТЗ | 2.6 | |
| 2.8 Ревью макетов против бизнес-ТЗ | 2.7 | |
| 2.9 Выбор варианта и приёмка макетов | 2.8 | ⏹ |
| 2.10 Переезд в рабочий файл и уборка | 2.9 | |
| — | 2.1 Каталог дизайн-системы | из `dp-catalog` |

### 7.2. Остальные фазы K

| Старый | Новый |
|---|---|
| 0.1 Установка машины | 0.1 Осмотр, 0.2а Установка |
| 0.2 Классификация | 0.2 |
| 0.2а Как продукт попадёт в приложение | удалён |
| 0.3 Свой git | 0.3 (GitHub обязателен) |
| 0.4 Проверка манифеста | 0.4 |
| 1.1–1.5 | 1.1–1.5 (1.3 — `ah-verifier brief`) |
| 3.1–3.7 | 3.1–3.7 |
| 4 (задачи), 4.1–4.7 | 4.1–4.7 |
| 5.1 Общие тесты | 5.1 Сквозные тесты HTTP |
| 5.2 Пробы контракта встраивания | 5.2 Сквозное ревью безопасности |
| 5.3, 5.3а, 5.3б | 5.3, 5.3а, 5.3б |
| 5.4 | 5.4 |
| 5.5 Приёмка на живом демо | 5.5 |
| 5.6 | 5.6 |
| 6.1–6.3 | 6.1–6.3 |
| 6.4–6.6 (передача и проверка внутри приложения) | удалены |
| 7.0–7.6 | 7.0–7.6 |
| — | 8.1–8.6 (журнал; из `08-lifecycle.md`, `escalation.md`; выключение 8.6 — `08-lifecycle.md` §6) |

### 7.3. Конвейер D (этапы 0–11) → новая доска

| Этап D | Новый шаг |
|---|---|
| (каталог, `dp-catalog`) | 2.1 |
| (поверхность, `dp-figma`) | 2.2 |
| 0 Контекст собран | 1.1 |
| 1 Бизнес-ТЗ | 1.2 |
| 2 Проверка бизнес-ТЗ | 1.3 |
| 3 Вопросы бизнесу | 1.4 ⏹ |
| 4 Приёмка бизнес-ТЗ | 1.5 ⏹ |
| 5 ТЗ для дизайнера | 2.3 |
| 6 Проверка ТЗ | 2.4 |
| 7 Отрисовка | 2.5 |
| 8 Проверка макетов | 2.6 |
| 9 Ревью против бизнес-ТЗ | 2.7 |
| 10 Приёмка макетов | 2.8 ⏹ |
| 11а Переезд | 2.9 |
| 11б Сдача | удалён (заменён 6.2–6.3) |

### 7.4. Файлы доски D → новые

| Старое (D) | Новое |
|---|---|
| `dizayn/profil.md` | `design/profil.md` (языки, заказчик, приёмщик — только в `project.yaml`) |
| `dizayn/<slug>/00-status.md` | `00-status.md` в корне проекта |
| `10-biznes-tz.md`, `20-dizayn-tz.md`, `30-revyu-pokrytiya.md`, `90-log-novogo.md` | `docs/10-biznes-tz.md`, `docs/20-dizayn-tz.md`, `docs/25-revyu-pokrytiya.md`, `docs/90-log-novogo.md` |
| `maket.html`, `paket-priyomki.html` | `design/maket.html`, `design/paket-priyomki.html` |
| «Три переключателя» шапки (типы, поверхность, объём) | поля `project.yaml`: `frontend.ui_types`, `design.surface`, `scope` |

## 8. Слова, которые не переносятся

Названия внутренних сервисов и продуктов заказчика, роли его мобильного приложения, его система задач, его дизайн-система, пути и хосты. Полный список запретного — словарь критерия 1 (`acceptance.md`); исполняет его `scripts/dev/check-clean.mjs`.

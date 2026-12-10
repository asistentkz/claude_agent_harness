# Артефакты проекта

Таблица — исходник `schema/artifacts.json`. Ключ — стабильный идентификатор, на который ссылаются доска (`status-mark done` проверяет существование файла по ключу), `ah-flow` (сверка доски с диском), скиллы, `qa-run` (пути спеки), `context-pack`, `check-links`. Путь меняется только вместе с `schema_version` харнесса.

## 1. Формат записи `schema/artifacts.json`

```json
{
  "biznes_tz": {
    "path": "docs/10-biznes-tz.md",
    "writer": "ah-brief",
    "readers": ["ah-verifier", "ah-spec", "ah-tz", "ah-qa-scenarist"],
    "steps": ["1.2", "1.3", "1.5"],
    "kind": "file",
    "required_when": "always",
    "template": "templates/docs/10-biznes-tz.md"
  }
}
```

- `kind`: `file` | `dir` | `glob`.
- `required_when`: `always` или выражение над манифестом (`frontend.kind != none`, `storage.type == postgres`) — по нему `status-mark apply-manifest` ставит `➖`, а `ah-flow` понимает, что файла быть не должно.
- `writer` — кто пишет: **скрипт** (`status-mark`, `init-env`, …) или **скилл/агент**. Артефакт, у которого писатель — скрипт, хук `ah-guard` защищает от прямой записи.
- Все пути — относительно корня проекта, с `/`. Корень харнесса: `.harness/` — копия, правится только `sync-to-project`.

## 2. Служебные и состояние

| Ключ | Путь в проекте | Кто пишет | Кто читает | Примечание |
|---|---|---|---|---|
| `manifest` | `project.yaml` | `ah-start` (0.2), человек по слову, `validate-manifest --migrate` | все скрипты, хуки, скиллы | маркер проекта |
| `status` | `00-status.md` | **только** `status-mark.mjs` | `ah-flow`, `status-print`, `ah-stop-check`, все скиллы | доска |
| `run_log` | `docs/run-log.md` | `run-log.mjs` (из `status-mark`; итог прогона задачи — по `10-build.md` §5) | `ah-flow`, итоги 6.3 | журнал переходов; `ah-check` файлов не пишет — его вердикт попадает в журнал через proof шага (`done 4.3 --proof …`) |
| `harness_copy` | `.harness/` | `sync-to-project.mjs` | хуки, скиллы | копия: scripts, schema, process, rules, guides, design, mvp, templates/docs, templates/design, hooks/pre-commit-gitleaks |
| `context_pack` | `.harness-pack/` | `context-pack.mjs` | агенты | пакет контекста; в `.gitignore` |
| `project_settings` | `.claude/settings.json` | `sync-to-project.mjs` | Claude Code | permissions, outputStyle |
| `claude_md` | `CLAUDE.md` | `sync-to-project.mjs` (0.3, 8.4): блок между маркерами | Claude Code | шесть правил харнесса дословно, при `kit: mvp` — правила MVP, карта (`.harness/process/00-flow.md`, `/ah-flow`); текст вне маркеров не трогается |
| `ci_workflow` | `.github/workflows/ah-check.yml` | `sync-to-project.mjs` (рендер из адаптеров) | GitHub Actions | перезаписывается при 8.4 |
| `repo_skeleton` | `backend/` (+ `.gitattributes`, `.gitignore`) | `ah-repo` из `templates/backend-<язык>/` | ядро проекта | `.gitattributes`: `* text=auto eol=lf` |
| `env` | `.env` | **только** `init-env.mjs` | процесс запуска (не агент) | чтение агентом запрещено (`permissions.deny`, `ah-guard`) |
| `secrets_dir` | `secrets/` | CLI каркаса, `init-env`, `qa/login` | человек, драйвер QA | gitignore; агент знает только путь |
| `security_exceptions` | `security-exceptions.yaml` | `human` — агент по слову человека (строку предлагает `ah-security`) | `ah-check` (аудит; добавленные в ветке — отдельной строкой warn `exceptions` для описания PR), `ah-security` | срок ≤ 30 дней |
| `pre_commit` | `.git/hooks/pre-commit` (копия `hooks/pre-commit-gitleaks`) | `sync-to-project.mjs` (0.3, 8.4) | git | агенту запись в `.git/hooks/` запрещена `ah-guard`; обход `--no-verify` блокирует `ah-guard` |

## 3. Фаза 1: бизнес-ТЗ

| Ключ | Путь | Кто пишет | Кто читает | Примечание |
|---|---|---|---|---|
| `kontekst` | `docs/05-kontekst.md` | `ah-brief` (записку возвращает `ah-scout`: он только читает) | `ah-verifier`, `ah-spec`, `ah-tz` | что уже есть, ограничения, соседи |
| `biznes_tz` | `docs/10-biznes-tz.md` | `ah-brief` | почти все (`ah-verifier`, `ah-design-verifier`, `ah-spec`, `ah-tz`, `ah-qa-scenarist`) | источник правды для заказчика; при экране — по методу `dp-brief`, без экрана — по `process/02-brief.md` |
| `paket_priyomki` | `design/paket-priyomki.html` | `paket-page.mjs` по данным `ah-brief` (1.4, 1.5) и `ah-draw` (2.8) | человек (приёмщик) | вопросы, ТЗ, макет одной страницей; для проектов без экрана — страница без макета |
| `profil` | `design/profil.md` | `ah-start` (при экране) | `ah-catalog`, `ah-spec`, `ah-draw` | тон, продукт, пояснения; **без** языков, заказчика, приёмщика — они только в манифесте (критерий 14) |

## 4. Фаза 2: дизайн (при `frontend.kind != none`)

| Ключ | Путь | Кто пишет | Кто читает |
|---|---|---|---|
| `katalog_ds` | `design/katalog.md` | `ah-catalog` | `ah-spec`, `ah-draw`, `ah-design-verifier`, `ui-lint` |
| `katalog_tokens` | `design/katalog/tokens.css` | `ah-catalog` | `ah-draw`, `ah-design-handoff`, `paket-page`, `ui-lint` |
| `katalog_layout` | `design/katalog/layout.css` (если этого нет в `tokens.css`) | `ah-catalog` | `ah-draw`, `ah-design-handoff`, `paket-page` |
| `katalog_snimki` | `design/katalog/snimki/` + `INDEX.md` (если экраны уже есть) | `ah-catalog` | `ah-scout`, `ah-draw`, `paket-page` |
| `dizayn_tz` | `docs/20-dizayn-tz.md` | `ah-spec` | `ah-draw`, `ah-design-verifier`, `ah-tz` |
| `revyu_pokrytiya` | `docs/25-revyu-pokrytiya.md` | `ah-design-verify` (итог агента `ah-design-verifier`, режимы maket и review; агент только читает) | `ah-draw`, человек |
| `maket` | `design/maket.html` | `ah-draw` | `ah-design-verifier`, `ah-design-handoff`, человек, `ah-qa-scenarist` |
| `maket_itog` | `design/maket-itog.html` | `ah-design-handoff` (2.9) | человек, `ah-tz`, `ah-qa-scenarist` |
| `log_novogo` | `docs/90-log-novogo.md` | `ah-draw` | `ah-design-verifier`, `ah-tz` | собранное руками и дефекты дизайн-системы |

Шаг 2.8 — приёмка человеком по странице `paket_priyomki`; отдельного артефакта у него нет.

## 5. Фаза 3: тех-задания

| Ключ | Путь | Кто пишет | Кто читает | `required_when` |
|---|---|---|---|---|
| `tz_obshchee` | `docs/30-tz-obshchee.md` | `ah-tz` | `ah-reviewer` (режим tz, 3.2), `ah-verifier`, `ah-task`, `ah-qa-scenarist` | always |
| `tz_back` | `docs/31-tz-back.md` | `ah-tz` | `ah-reviewer` (режим tz, 3.4), `ah-verifier` (plan — только 8.1 и пересборка задач), `ah-task` | `scope == produkt && kit == full` |
| `tz_front` | `docs/32-tz-front.md` | `ah-tz` | `ah-reviewer` (режим tz, 3.6), `ah-verifier` (plan — только 8.1 и пересборка задач), `ah-task` | `frontend.kind != none && scope == produkt && kit == full` |
| `sverka` | `docs/33-sverka.md` | ведущий `ah-tz`: `ah-verifier` режим sverka (3.7) возвращает таблицу текстом | `ah-tz`, человек | always |

## 6. Фаза 4–5: код и проверка

| Ключ | Путь | Кто пишет | Кто читает | `required_when` |
|---|---|---|---|---|
| `tasks_table` | раздел «Задачи фазы 4» в `00-status.md` | `status-mark task` | `ah-build`, `ah-flow` | always |
| `e2e_http` | `backend/e2e/` (тесты) + `docs/50-e2e.md` (итог) | `ah-task` / `ah-qa` | `ah-check`, `ah-security` | обязательно при `frontend.kind == none` |
| `security_report` | `docs/55-security.md` | ведущий `ah-qa`: `ah-security` (product, 5.2) возвращает отчёт текстом | человек, `ah-handoff` | always |
| `qa_plan` | `qa/scenarios/*.json` | `ah-qa-scenarist` | `qa-run`, `plan-check` | `frontend.kind != none` |
| `qa_report` | `docs/50-qa-report.md` | `qa-report.mjs` | человек, `ah-qa-second-judge` | `frontend.kind != none` |
| `qa_map` | `docs/52-karta-produkta.md` | `qa-map.mjs` | человек | `frontend.kind != none` |
| `qa_tochnost` | `docs/51-qa-tochnost.md` | `qa-tochnost.mjs` | человек | `frontend.kind != none && !acceptor.self` |
| `qa_memory` | `qa/pamyat.md` | `ah-qa` (дописывает) | `ah-qa-scenarist`, `qa-run` | `frontend.kind != none` |
| `qa_stop` | `qa/karta-stop.json` | `human` — агент по слову человека | `qa-map` | то же; исключения карты (опасные кнопки) |
| `qa_trap` | `qa/_lovushka.json` (единственный путь; шаблон `templates/project/qa/_lovushka.json`) | заготовку кладёт `sync-to-project.mjs`, если файла нет; одно слово меняет только человек | `qa-run` (ловушка идёт первой) | то же; хук блокирует запись агента |
| `qa_user` | `secrets/qa-user.json` | CLI каркаса (`qa/login`) только в dev/test | драйвер QA | **агент не читает** |

## 7. Фаза 6–8

| Ключ | Путь | Кто пишет | Кто читает | `required_when` |
|---|---|---|---|---|
| `spec` | `docs/SPEC.md` | `ah-handoff` | человек, инженеры после | always |
| `api` | `docs/API.md` | `ah-handoff` | человек | always |
| `schema_doc` | `docs/SCHEMA.md` | `ah-handoff` | человек | `storage.type == postgres` |
| `runbook` | `docs/RUNBOOK.md` | `ah-handoff`, `ah-server` (7.6) | человек, `ah-flow` (8.5) | always |
| `privacy` | `docs/PRIVACY.md` | `ah-handoff` | человек | `storage.type != none` |
| `changelog` | `CHANGELOG.md` | `ah-handoff`, `ah-task` | человек | always |
| `delivery` | `docs/60-postavka.md` | `ah-handoff` (6.2) | человек | always |
| `itogi` | `docs/60-itogi.md` | `ah-handoff` (6.3) | `ah-flow` | always |
| `server_doc` | `docs/70-server.md` | `ah-server` | человек | `hosting.kind != local-demo` |
| `repo_ruleset` | запись в GitHub (защита `main`) | `ah-repo` через `gh api` | — | always; факт фиксируется строкой в `docs/run-log.md` |

## 8. Правила целостности

1. Для каждого ключа с `steps` — шаги доски должны ссылаться на ключ, существующий в `artifacts.json` (проверка `tests/unit/artifacts.test.mjs`). Обратное: ключ без шага допустим (служебные).
2. Каждый `writer` — существующий скилл, агент или скрипт (проверка по `skills/`, `agents/`, `scripts/` в `tests/unit/artifacts.test.mjs`). Человек писателем не записывается: если файл правится по слову человека, писатель — скилл, который вносит правку, а в `note` — «по слову человека».
3. У каждого файла `templates/docs/` и `templates/design/` есть ключ с полем `template`; поле `template` стоит у всех ключей, для которых есть шаблон в `templates/docs`, `templates/design`, `templates/project`.
4. Каждый путь шаблона существует в репо харнесса.
5. Нет ни одного пути с четырьмя запрещёнными именами папок.
6. Пути в `artifacts.json` — единственное место, где скрипты берут пути спеки (`qa-run`, `plan-check`, `context-pack`); зашитых путей в коде нет.
7. Нумерация файлов `docs/`: `05` контекст, `10` бизнес-ТЗ, `20` ТЗ дизайнера, `25` ревью покрытия, `30–33` тех-ТЗ и сверка, `50–55` проверка, `60` поставка и итоги, `70` сервер, `90` журнал нового. Решение принято при слиянии двух нумераций (у источников они пересекались).

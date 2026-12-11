---
name: ah-repo
description: Свой GitHub-репозиторий проекта — приватное репо, каркас стека, .harness/, CLAUDE.md, CI, защита main, хук на секреты, .env скриптом. Звать на шаге 0.3.
---

# Свой GitHub-репозиторий

Шаг 0.3. Без него не начинается ни одна задача: код без истории теряется, а `main` без
защиты превращается в свалку. **GitHub обязателен** для каждого проекта: ветки, PR, CI.

Все команды запускаешь ты; человек не набирает команд. Вход в `gh` проверил осмотр (0.1).

## Что сделать

Выполни `.harness/process/01-start.md` §4 (до этого шага — `<харнесс>/process/01-start.md`;
харнесс — по `AGENT_HARNESS_HOME` или `~/.claude/agent-harness.json`).

1. **Слово человека.** Создание репозитория и первая отправка — действие вне машины: назови его
   («Создаю приватный репозиторий `<id>` на твоём GitHub и отправляю туда заготовку. Да?»)
   и дождись «да». Одно «да» покрывает весь шаг. Репо **приватное по умолчанию**, имя — `id`
   из манифеста.
2. `git init`, ветка `main`.
3. **Каркас** по языку (`backend.language`): `<харнесс>/templates/backend-<язык>/` → `backend/`
   целиком (`backend-go`, `backend-python`, `backend-php`). При `frontend.kind: templates` страницы
   уже в каркасе: Go — `backend/web/{templates,static}`, обработчики `backend/internal/web`;
   Python — `backend/web/{templates,static}`, обработчики `backend/app/web`; PHP —
   `backend/resources/views`, `backend/public/static`, контроллеры `backend/app/Http/Controllers`.
4. **Копия харнесса, настройки проекта и хук на коммит** — одной командой:

   ```
   node "<харнесс>/scripts/sync-to-project.mjs"
   ```

   Пишет `.harness/` (с образцами `templates/docs` и `templates/design`), `.claude/settings.json`
   проекта (разрешения, запреты на чтение `.env*` и `secrets/`, стиль `ah-prostymi-slovami`),
   блок `.gitignore` (`.env`, `secrets/`, `.harness-pack/`, сборка), `.gitattributes`
   (`* text=auto eol=lf`), CI `.github/workflows/ah-check.yml` — тот же `ah-check`, что
   локально, — **хук на секреты** `.git/hooks/pre-commit` (копия `hooks/pre-commit-gitleaks`)
   при экране — заготовку ловушки `qa/_lovushka.json`, `CLAUDE.md` проекта (п. 5) и зависимости
   скриптов (`npm ci` в `.harness/scripts`). Руками эти файлы не правишь: писатель
   у них один. В `.git/hooks/` сам не пишешь — `ah-guard` запрещает; хук ставит только скрипт.
   Обход `--no-verify` блокирует `ah-guard`.
5. **`CLAUDE.md`** проекта генерирует `sync-to-project` из п. 4: блок между маркерами — шесть
   правил харнесса, при `kit: mvp` — правила MVP, карта (`.harness/process/00-flow.md`, `/ah-flow`).
   Руками блок не правишь; свой текст — вне маркеров.
6. **`.env`** — только `node .harness/scripts/init-env.mjs`. Он единственный писатель `.env`;
   ты файл не открываешь и значений не видишь.
7. **Первый коммит** `chore: каркас проекта <id>`.
8. **Репозиторий и первая отправка** — по «да» из п. 1:
   `gh repo create <владелец>/<id> --private --source . --push`. Это команда `gh`, а не
   `git push`: `ah-guard` её не блокирует, Claude Code спросит разрешение окном. Отправка
   идёт **до** защиты `main` (п. 10). Адрес — в поле `repo` манифеста.
9. **Пароль базы для CI** — слепым пайпом, как в
   `.harness/process/01-start.md` §4 п. 10.
10. **Защита `main`** — после первой отправки: правило репозитория через `gh api`
    (`repos/<владелец>/<id>/rulesets`): прямой push запрещён, только PR с зелёным `ah-check`.
    Факт — строкой в `docs/run-log.md` (её пишет `run-log.mjs`). Тариф не даёт защиту
    приватного репо — скажи человеку, что остаётся только локальный запрет хука `ah-guard`
    на push в `main`, и это слабее.
11. `node .harness/scripts/status-mark.mjs done 0.3 --proof "<адрес репо>, CI зелёный"`.

## Трейлеры в каждом коммите

```
Assisted-by: claude-code:<модель>
Ref: <ссылка на задачу проекта>
```

`Co-authored-by` для модели не используется: соавтор — человек, инструмент указывается
отдельной строкой.

## Задачник

Задачи и замечания живут в Issues этого же репозитория. Ссылки в коммитах и документах —
только на него.

## Чего не делать

- **Не создавать публичный репозиторий** без прямой просьбы человека.
- **Не коммитить `.env` и `secrets/`** — даже с заглушками.
- **Не отключать защиту `main`, чтобы «быстро поправить».**
- **Не править `.harness/`, `.claude/settings.json`, `ah-check.yml` руками** — только
  `sync-to-project`.

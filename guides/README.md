# Руководства по коду

Как пишется код проекта. Читает агент-исполнитель перед задачей фазы 4 и ревьюер на шаге 4.4. Весь пакет целиком не читается: открой профиль своего стека, он скажет, какие файлы применимы.

## Порядок чтения

1. Открой профиль стека: `guides/profiles/<backend.language>.md` из `project.yaml` — [profiles/go.md](profiles/go.md), [profiles/python.md](profiles/python.md) или [profiles/php.md](profiles/php.md).
2. Из профиля возьми список применимых файлов.
3. Файл, чей `applies_to` не совпадает с файлами задачи, не читай.
4. `auth` в манифесте не `none` — прочитай [auth.md](auth.md) до первой строки кода, где появляется вход, сессия, пароль, приглашение или служебный токен.
5. `storage.type: postgres` — прочитай [own-db.md](own-db.md) до первой миграции или запроса.

Правила безопасности и данных людей действуют всегда и стоят выше этих руководств: [../rules/security.md](../rules/security.md), [../rules/privacy.md](../rules/privacy.md). При расхождении действует порядок из [../rules/process.md](../rules/process.md).

## Индекс

| Файл | Когда читать | `applies_to` |
|---|---|---|
| [profiles/go.md](profiles/go.md) | любая задача с `backend.language: go` — первым | `backend/**` |
| [profiles/python.md](profiles/python.md) | любая задача с `backend.language: python` — первым | `backend/**` |
| [profiles/php.md](profiles/php.md) | любая задача с `backend.language: php` — первым | `backend/**` |
| [backend/architecture.md](backend/architecture.md) | раскладка кода, новый модуль, сборка зависимостей, фоновая работа | `backend/cmd/**`, `backend/internal/**`, `backend/app/**`, `backend/bootstrap/**`, `backend/routes/**`, `backend/config/**` |
| [backend/http-handlers.md](backend/http-handlers.md) | новый или изменённый адрес, страница, форма | Go: `backend/internal/**/*handler*.go`, `backend/internal/server/**`, `backend/internal/web/**`, `backend/web/**`; Python: `backend/app/**/handlers*.py`, `backend/app/server.py`, `backend/app/web/**`; PHP: `backend/app/Http/**`, `backend/routes/**`, `backend/resources/views/**` (`*.blade.php`), `backend/public/static/**` |
| [backend/errors.md](backend/errors.md) | любой код, который возвращает или обрабатывает ошибку | `backend/**/*.go`, `backend/**/*.py`, `backend/**/*.php` |
| [backend/sql.md](backend/sql.md) | запрос к базе, хранилище, транзакция | Go: `backend/internal/**/store*.go`, `backend/internal/db/**`; Python: `backend/app/**/store*.py`, `backend/app/db.py`; PHP: `backend/app/Models/**`, `backend/app/**/*Store.php`, `backend/app/**/*Repository.php`; все: `backend/**/*.sql` |
| [own-db.md](own-db.md) | `storage.type: postgres`: схема, миграции, данные людей в базе | `backend/migrations/**`, `backend/database/migrations/**`, `backend/**/*.sql`, `backend/internal/db/**`, `backend/app/db.py` |
| [auth.md](auth.md) | `auth: own-accounts` или `service-token` | `backend/internal/auth/**`, `backend/app/auth/**`, `backend/app/Auth/**`, `backend/app/Http/Controllers/{Login,Invite}Controller.php` и любой обработчик за входом |

## Общее для всех файлов

- Каркас из `templates/backend-<язык>/` лежит в проекте в `backend/`. Его части не выбрасываются: каждая закрывает конкретную ошибку (что именно — в профиле).
- Запуск и проверки — только командами харнесса: `node .harness/scripts/run.mjs dev|migrate-up|migrate-down|test|check|status|qa`, проверка целиком — `node .harness/scripts/ah-check.mjs`. Вердикт скрипта не пересматривается.
- Тест пишется раньше кода (шаг 4.1) и лежит рядом с кодом по правилу стека.
- Ноль предупреждений линтера. Подавление комментарием запрещено.
- Задача — не больше 400 строк кода, тесты не в счёт.
- Комментарий объясняет «почему», а не «что». Понятное имя лучше комментария. Закомментированный код не оставляют.
- Поведение не ветвится по отображаемому тексту — только по коду, флагу, значению перечисления.

## Как сюда добавляется стек

Новый язык бэкенда = адаптер в `scripts/stacks/`, каркас в `templates/`, профиль в `guides/profiles/` и запись в схеме манифеста (`docs/arch/stack-adapter.md` в репозитории харнесса). Файлы `guides/backend/*` описывают принцип, общий для всех стеков, и таблицу «Как в стеке» с приёмами Go, Python и PHP; новый стек добавляет в неё свою колонку, а различия каркасов записывает в `docs/arch/parity.md` репозитория харнесса.

# Установщик

Два слоя: **установка на машину** (`install.mjs`: один раз на машину, кладёт скиллы, агентов, хуки в `~/.claude`) и **синхронизация в проект** (`sync-to-project.mjs`: кладёт копию `.harness/` и настройки в конкретный проект). Установщик не трогает ничего, что не принадлежит харнессу, и идемпотентен.

## 1. Загрузчики

| Файл | Что делает |
|---|---|
| `install.ps1` | **Только ASCII** (Windows PowerShell 5.1 читает файл без BOM как ANSI; кириллица ломает разбор). Проверяет `node --version` ≥ 20; нет Node — печатает команду `winget install --id OpenJS.NodeJS.LTS -e` и просит запустить скрипт заново после перезапуска терминала. Затем `node "$PSScriptRoot\scripts\install.mjs" @args`. Код возврата передаётся наружу |
| `install.sh` | POSIX sh, `set -eu`, проверка `node`; нет — подсказка по ОС (`brew install node`, `sudo apt-get install -y nodejs`). Затем `exec node "$(dirname "$0")/scripts/install.mjs" "$@"`. Проходит `shellcheck` (критерий 8) |

Все русские сообщения выводит `install.mjs` (UTF-8, `process.stdout`), загрузчики сообщают минимум и по-английски/латиницей. Профиль оболочки (`$PROFILE`, `.bashrc`, `.zshrc`) загрузчики и установщик **не меняют**.

## 2. Алгоритм `install.mjs`

Опции: `--uninstall`, `--dry-run`, `--claude-home <путь>` (по умолчанию `~/.claude`, для тестов — подставной), `--no-doctor`, `--yes`.

1. **Корень харнесса** — каталог выше `scripts/`; читает `KIT_VERSION`. `HOME_DIR = realpath`.
2. **Предусловия:** Node ≥ 20; `CLAUDE_HOME` существует (нет — создаёт; не Claude Code установлен — предупреждает, не прерывает).
3. **Копирование скиллов:** `skills/ah-*` → `CLAUDE_HOME/skills/ah-*`. Только каталоги с префиксом `ah-`. Файлы сравниваются по содержимому (SHA-256): одинаковые не трогаются; различающиеся — перезаписываются (это файлы харнесса). Файлы в `CLAUDE_HOME/skills/ah-*`, которых нет в источнике (остались от старой версии), удаляются — только внутри каталогов `ah-*`.
4. **Агенты:** `agents/ah-*.md` → `CLAUDE_HOME/agents/` — то же правило.
5. **Стиль:** `output-styles/ah-prostymi-slovami.md` → `CLAUDE_HOME/output-styles/`.
6. **Хуки:** `hooks/*.mjs` и `pre-commit-gitleaks` → `CLAUDE_HOME/agent-harness/hooks/`. Каталог принадлежит харнессу целиком (при установке синхронизируется зеркально).
7. **Указатель:** `CLAUDE_HOME/agent-harness.json` = `{ "home": "<абсолютный путь корня харнесса>", "version": "<KIT_VERSION>" }`. Скиллы и скрипты проекта находят харнесс по `AGENT_HARNESS_HOME` (приоритет) или по указателю.
8. **Слияние хуков** в `CLAUDE_HOME/settings.json` — §3.
9. **Doctor:** `node scripts/doctor.mjs` (без `--install`, если не просили): печатает, чего не хватает и командой для ОС; код возврата `1`, если обязательное отсутствует. С `--install` дополнительно запускает команды установки (`setup/fresh-env.mjs`): в порядке `needs` (`uv` раньше `python`, `php` раньше `php-ext`), после каждого требования — повторный поиск по известным папкам и дополнение PATH. В командах установки `{scripts}` заменяется абсолютным путём `scripts/` работающей копии харнесса: на шаге 0.2а копии `.harness/` в проекте ещё нет (она появляется на 0.3). Без проекта `doctor` проверяет общее (git, Node, gh); с `project.yaml` — ещё рантайм выбранного стека, `psql` при postgres и Chrome при экране.
10. **Сводка:**

    ```
    [ok]   скиллы: 25 (без изменений)
    [ok]   агенты: 8 (обновлено 1)
    [ok]   стиль: ah-prostymi-slovami
    [ok]   хуки: 5 в ~/.claude/agent-harness/hooks
    [ok]   settings.json: без изменений
    [ok]   указатель: ~/.claude/agent-harness.json (0.2.0)
    [!!]   doctor: нет gh — winget install --id GitHub.cli -e
    ```
    `[ok]`, `[!!]` (требует действия), `[--]` (пропущено). Код возврата 0, если нет `[!!]`, иначе 1.

`outputStyle` и `permissions` в `CLAUDE_HOME/settings.json` **не пишутся**: они — настройка проекта (§5), чтобы в чужих проектах человека харнесс ничего не менял.

## 3. Слияние хуков в `settings.json`

Источник — `hooks/settings.template.json`, в командах плейсхолдер `$AGENT_HARNESS_HOME`; установщик подставляет абсолютный путь `…/agent-harness/hooks/<имя>.mjs` (в кавычках, с `/` и на Windows).

Хуки харнесса:

| Событие | matcher | Команда |
|---|---|---|
| `PreToolUse` | `Edit\|Write\|MultiEdit\|NotebookEdit\|Read\|Grep\|Bash\|PowerShell` | `node "<hooks>/ah-guard.mjs"` |
| `PostToolUse` | `Edit\|Write\|MultiEdit` | `node "<hooks>/ah-post-edit-ui-lint.mjs"` |
| `Stop` | — | `ah-stop-check.mjs` (timeout 90); `ah-stop-prostymi-slovami.mjs` (timeout 10); `ah-stop-ritorika.mjs` (timeout 10) |

Алгоритм:

1. Прочитать `settings.json` (нет — `{}`). Не JSON → **остановиться** с сообщением, ничего не менять.
2. **Резервная копия** `settings.json.ah-backup-<ГГГГММДД-ЧЧММСС>` рядом — **до** записи, и только если содержимое изменится (при «без изменений» копия не создаётся). Копия — побайтовая.
3. Для каждого события: в массиве групп **удалить только** команды, у которых строка `command` оканчивается на `…/ah-*.mjs"` (хвост `ah-<что-то>.mjs` в каталоге `agent-harness/hooks`). Опустевшая группа (`hooks: []`) удаляется; чужие хуки в той же группе остаются.
4. Добавить свои записи, как отдельные группы (`matcher` + `hooks`). Чужие группы не переупорядочиваются.
5. Всё остальное (`permissions`, `env`, `model`, чужие хуки, неизвестные ключи) сохраняется **равным по содержимому**. Порядок ключей и форматирование: отступ 2, ключи в исходном порядке (разбор `JSON.parse` сохраняет порядок вставки; комментарии в `settings.json` недопустимы по формату).
6. Записать во временный файл и переименовать (атомарно); перечитать и сравнить, что чужие записи совпали.
7. Если итоговое содержимое равно прочитанному — «без изменений», запись и копия не делаются.

Свойство, которое проверяет тест (критерий 7): снимок чужих записей до/после равен структурно; чужие файлы `skills/`, `agents/`, `hooks/` побайтно равны; повторный запуск печатает «без изменений» для каждой строки.

## 4. `--uninstall`

1. Удалить `CLAUDE_HOME/skills/ah-*`, `agents/ah-*.md`, `output-styles/ah-prostymi-slovami.md`, `agent-harness/`, `agent-harness.json`.
2. Из `settings.json` — резервная копия, затем удалить только записи с командой `…/ah-*.mjs`; пустые группы убрать; остальное равно содержимому.
3. Проекты **не трогает**: `.harness/`, `.claude/settings.json` проекта и `project.yaml` остаются (проект принадлежит человеку); в сводке — подсказка, как убрать вручную.
4. Повтор — «без изменений».

## 5. `sync-to-project.mjs`

Запускается из `ah-repo` (0.3) и `ah-flow` (шаг 8.4 «обновление харнесса»), вручную: `node <харнесс>/scripts/sync-to-project.mjs [путь]`. Идемпотентен.

Что пишется в проект:

| Что | Куда | Правило |
|---|---|---|
| Копия: `scripts/`, `schema/`, `process/`, `rules/`, `guides/`, `design/`, `mvp/`, `templates/docs/`, `templates/design/`, `hooks/pre-commit-gitleaks`, `KIT_VERSION` | `.harness/` | зеркально; лишнее в `.harness/` удаляется (кроме служебного `.harness/.deps-hash`); `node_modules/` не копируется |
| Зависимости скриптов | `.harness/scripts/node_modules/`, хеш `package-lock.json` — в `.harness/.deps-hash` | `npm ci` сам, если `node_modules/` нет или хеш lock-файла сменился; `--deps` — принудительно. Из копии в проекте разрешён только режим `node .harness/scripts/sync-to-project.mjs --deps` (его советует сообщение «не установлены библиотеки») |
| Блок правил между маркерами `<!-- agent-harness: начало блока … -->` … `<!-- agent-harness: конец блока -->` | `CLAUDE.md` проекта | шесть правил из `CLAUDE.md` харнесса дословно (ссылки переписаны на `.harness/…`), при `kit: mvp` — `mvp/CLAUDE.md`, карта `.harness/process/00-flow.md` и `/ah-flow`; без абсолютных путей. Нет файла — создаётся; есть без маркеров — блок дописывается в конец; есть с маркерами — заменяется только блок. Пересобирается при каждом sync (8.4) |
| `permissions.allow` (общие + `adapter.permissions` из активных адаптеров: команды стека приходят только отсюда, шаблон харнесса их не держит) и `deny` (чтение `.env*`, `secrets/**`, `*.pem`, `*.key`, `credentials*`) | `.claude/settings.json` проекта | слияние: добавляются недостающие строки, чужие остаются; `defaultMode: acceptEdits` ставится, только если режим не выбран |
| `outputStyle: "ah-prostymi-slovami"` | `.claude/settings.json` проекта | если не выбран другой |
| Строки адаптеров `gitignore` + `.env`, `secrets/`, `.harness-pack/`, `bin/` | `.gitignore` | дописываются недостающие в блок `# agent-harness` |
| `* text=auto eol=lf` | `.gitattributes` | если файла нет — создаётся; есть — строка добавляется при отсутствии |
| Рендер `ah-check.yml` | `.github/workflows/ah-check.yml` | из `ci` адаптеров: checkout → setup → services → `node .harness/scripts/ah-check.mjs --ci`; при postgres — `DATABASE_URL` и `TEST_DATABASE_URL` (шаг `<id>:testdb`), плюс `ci.env` адаптера |
| Хук на коммит: копия `hooks/pre-commit-gitleaks` | `.git/hooks/pre-commit` (путь по `git rev-parse --git-path hooks/pre-commit`) | ставит только скрипт: агенту запись в `.git/hooks/` запрещена `ah-guard`. Нет git — пропуск с подсказкой; чужой хук не перезаписывается (код 1 и сообщение) |
| Заготовка ловушки QA `templates/project/qa/_lovushka.json` | `qa/_lovushka.json` | только при `frontend.kind ≠ none` и только если файла нет; дальше правит человек |
| Указатель версии | `.harness/KIT_VERSION`; поле «Версия харнесса» в доске обновляет `status-mark` на `done 8.4` и `apply-manifest` | |

`allow` не содержит отправки наружу (`git push`, `ssh`, деплой) — их разрешает человек. Опасные флаги разрешённых команд (`git commit -n`, `--no-verify`, `git switch -f`) ловит `ah-guard`: флаги разрешением не ограничиваются.

## 6. Хуки — общие правила

- **Корень проекта** ищется от `payload.cwd`, а для файловых инструментов — от пути файла: вверх по дереву до `project.yaml` со строкой `harness: agent-harness`. Не нашёл — **вне проекта, exit 0**, ничего не печатает.
- Блокировка = exit 2 и причина в stderr простыми словами и с тем, что делать.
- `ah-guard` блокирует: запись в `.env*`, `.harness/`, `secrets/`, `qa/_lovushka.json`, `00-status.md` (прямая), `.git/hooks/`; `git push` в `main`/`master` (явно или с ветки `main`) и принудительный push (`-f`, `--force*`, `+ref`); `--no-verify`, `-n` у `commit`; `git switch -f`, `git branch -D`, `git reset --hard` по правилу; чтение `.env*` и `secrets/` через `cat`/`type`/`Get-Content`. Обычный `git push` в ветку хук **не** блокирует: его, как любую отправку наружу, согласует с человеком окно разрешения Claude Code (`git push` нет в `allow`). Первая отправка на 0.3 — `gh repo create <владелец>/<id> --private --source . --push` (команда `gh`, а не `git push`; ruleset на `main` ставится после неё). В командах оболочки запись ловится, только когда защищённый путь — **цель записи**: цель редиректа `>`/`>>`, аргумент `tee`, назначение `cp`/`install`/`Copy-Item`, аргумент `mv`/`rm`/`sed -i`/`Set-Content`/`Out-File` и подобных, путь внутри кода `python -c`/`node -e`. Упоминание без записи (`cat 00-status.md 2>&1`, `grep x .env.example`) не блокируется.
- Дополнительно `ah-guard` (сверено с `hooks/ah-guard.mjs` и `tests/guard/cases/*.json`):
  - защита `project.yaml`: правка допустима, только если строка-маркер `harness: agent-harness` осталась; через оболочку файл не правится;
  - запись в `.claude/settings.json` и `.claude/settings.local.json`, а также в `.git` (не только `.git/hooks/`);
  - matcher хука включает `Grep`: чтение защищённых путей запрещено и ему;
  - `git push --all`, `--mirror`, `--delete`, `--prune`, удаление ветки на сервере (`:ref`), `+ref`, refspec со `*`;
  - git с глобальными опциями (`git -C <путь>`, `-c`, `--git-dir`, `--work-tree`) разбирается так же, как без них;
  - `rm`, `mv` по защищённым путям и по их предкам (удаление каталога, внутри которого лежит защищённое);
  - `git checkout` и `git restore` путей, которые перезаписали бы защищённый файл;
  - `core.hooksPath`, `core.fsmonitor`, `core.sshCommand`, `alias.*` со значением на `!`, `filter.*` (clean/smudge/process/required);
  - `--upload-pack`, `--receive-pack`, `--exec`, `-u`: произвольный запуск команды.
- `ah-stop-check` — замена `stop-vc-check` из кита, не 1:1. Перед остановкой агента: (1) запускает `.harness/scripts/ah-check.mjs --fast --json` (manifest, ui, l10n — без стека и сети; до шага 0.3 копии нет — пропуск). Красный — блок кодом 2 и список красных шагов в stderr агенту; **один раз**: повторная остановка с `stop_hook_active: true` проходит (exit 0), чтобы не зациклиться. Вывод не JSON (нет зависимостей) — не блокирует. (2) Проверяет, что `▶` на доске осмысленно (есть `Передача` или шаг закрыт): при `AGENT_HARNESS_STRICT_STOP=1` — блок кодом 2, без переменной только напоминает.
- Стоп-хуки `ah-stop-prostymi-slovami`, `ah-stop-ritorika` проверяют ответ агента на жаргон и риторику; вне проекта — exit 0.

## 7. Windows: подводные камни

| Тема | Что делаем |
|---|---|
| **PowerShell 5.1 и кодировка** | `install.ps1` — чистый ASCII, без BOM; сообщения по-русски печатает Node. Скрипты `.mjs` пишутся UTF-8 без BOM; консоль переключается `[Console]::OutputEncoding` через Node `process.stdout` не требуется. Запрещены в `.ps1` длинные тире, кириллица, `$var?` в строках (писать `${var}?`) |
| **PATH после `winget`** | Новый PATH виден только в новых процессах. После установки `doctor --install` не вызывает установленное по имени: ищет по известным папкам (`scripts/lib/tools.mjs`: `%ProgramFiles%\Go\bin`, `%ProgramFiles%\Git\cmd`, `%ProgramFiles%\GitHub CLI`, `%ProgramFiles%\PostgreSQL\<версия>\bin`, `%ProgramFiles%\Google\Chrome\Application`, папки winget для `uv` и `php` — `%LOCALAPPDATA%\Microsoft\WinGet\Packages\<id>_…\`) и дописывает в `PATH` **текущего процесса**. Эти же папки ядро ставит первыми в PATH команд адаптера (`ah-check`, `run.mjs`, `qa/*`): шаг зовёт тот же exe, что нашёл `doctor`, даже если в PATH лежит старый `php` или `python`. PHP из XAMPP в известные папки не входит. Шаг 0.2б — плановый перезапуск Claude Code, чтобы PATH подхватился насовсем |
| **UAC** | `winget` и установщик PostgreSQL запрашивают повышение прав. Установщик не повышается сам: выводит «сейчас появится окно — нажми «Да»» и запускает команду; отказ = `[!!]` с командой для ручного запуска от администратора. Символические ссылки без режима разработчика не создаются — харнесс их не использует (копии, не ссылки) |
| **PostgreSQL** | `setup/pg-install.mjs`: генерирует пароль суперпользователя (`crypto.randomBytes`), передаёт установщику (`--superpassword` через переменную среды процесса, не в аргументах и не в логе) и кладёт в `%APPDATA%\postgresql\pgpass.conf` (права только пользователю: `icacls … /inheritance:r /grant:r %USERNAME%:F`). **Пароль в чат и в вывод не попадает.** `init-env` перебирает: `pgpass` → пользователь ОС (macOS, brew) → инструкция человеку (его не просят вводить пароль в чат). `psql` ищется по известным папкам, не только по PATH |
| **uv и Python** | `winget install --id astral-sh.uv -e`; Python 3.14 ставит сам uv (`uv python install 3.14`) — системный Python не нужен и не мешает. На Linux `setup/uv-install.mjs` качает архив с GitHub Releases со сверкой sha256 в `~/.local/bin` (без `curl \| sh`) |
| **PHP** | `winget install --id PHP.PHP.8.5 -e` кладёт PHP без `php.ini`. `setup/php-setup.mjs` (требование `php-ext`) создаёт `php.ini` из `php.ini-development` — существующий не затирает, перед правкой разовая копия `php.ini.ah-backup` — и включает `extension_dir="ext"`, `curl`, `fileinfo`, `intl`, `mbstring`, `openssl`, `pdo_pgsql`, `pgsql`, `sodium`, `zip`; `--check` сверяет расширения и `PASSWORD_ARGON2ID`. Composer в систему не ставится: шаг `php:deps` кладёт закреплённый `composer.phar` (sha256) в `backend/.tools/` |
| **pgpass** | Формат строки `host:port:db:user:password`; на Windows путь `%APPDATA%\postgresql\pgpass.conf`, на POSIX `~/.pgpass` с правами `0600` (без них libpq игнорирует). `PGSERVICEFILE` для сервисных профилей — не требуется в проекте |
| **CRLF** | `.gitattributes` `* text=auto eol=lf` в проекте и в самом харнессе; `.sh` и `.mjs`-шебанги иначе ломаются под WSL/CI. Скрипты записи (`status-mark`, `init-env`) пишут LF. Тесты сравнения файлов нормализуют окончания только там, где это явно нужно, а не повсеместно |
| **Пути** | В хуках и settings — `/`, в кавычках: пробелы в `C:\Users\Имя Фамилия` не ломают разбор. Никаких абсолютных путей в файлах харнесса (критерий 15); абсолютные пути только в указателе машины |
| **Длинные пути (260)** | Каталог проекта выбирается недлинным (`ah-start` предупреждает, если путь > 100 символов) |
| **Права на запись** | Каталог проекта не в `Program Files`, не в OneDrive-синхронизируемой папке «Документы» (предупреждение: блокировки файлов `.git`) |
| **Антивирус** | Установка `gitleaks`/бинарей может ловиться SmartScreen; подсказка в `USTANOVKA.md` |

## 8. Тесты установщика (`tests/install/`)

Поддельный `CLAUDE_HOME` во временном каталоге с чужими скиллами, агентами, хуками и `settings.json` (в том числе с чужими записями в тех же событиях). Сценарии: чистая установка; повтор («без изменений», резервная копия не создана); чужие файлы побайтно равны; чужие записи `settings.json` равны структурно; устаревший файл внутри `skills/ah-*` удалён; `--uninstall` возвращает чужое состояние; битый `settings.json` → остановка без записи; `--dry-run` ничего не пишет. Установка рядом с чужими китом и общим конфигом, которые тоже кладут хуки, — отдельный сценарий критерия 7.

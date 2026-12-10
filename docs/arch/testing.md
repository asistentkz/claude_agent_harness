# Тесты харнесса

Тесты проверяют сам харнесс (не проекты вайбкодеров). Встроенный раннер `node --test`, без внешних зависимостей. Тесты пишутся **до** кода по этому документу и `acceptance.md`.

```
node --test                                   # всё (из корня; каталог аргументом Node 22+ не принимает)
node --test "tests/manifest/*.test.mjs"       # одна папка
node --test --test-name-pattern="guard" "tests/guard/*.test.mjs"
```

## 1. Структура

| Папка | Что проверяет | Критерии |
|---|---|---|
| `tests/unit/` | библиотека `scripts/lib`, `diffSize`, `findProjectRoot`, `status-mark`, адаптеры (контракт), `artifacts.json`, `trace-check`, `rules-index` | 11, 16 и опора для остальных |
| `tests/manifest/` | `validate-manifest` на 12 фикстурах + табличные случаи, миграции схемы | 10 |
| `tests/check/` | `ah-check` на негативных фикстурах по стеку | 5 |
| `tests/pairing/` | `test-pairing` на примерах Go (позже `.py`, `.php`, `.ts`) | 6 |
| `tests/guard/` | `ah-guard` — фикстуры payload | 12 |
| `tests/hooks/` | стоп-хуки и post-edit хук; поведение вне проекта | 12 |
| `tests/install/` | установщик на поддельном `~/.claude` | 7, 8 |
| `tests/links/` | `check-links` | 2 |
| `tests/clean/` | `dev/check-clean` и `allow.json` | 1, 15 |
| `tests/skeleton/` | каркас Go в пустой папке; тесты самого каркаса | 3, 4 |

Общие помощники — `tests/_helpers.mjs`: временные каталоги (`mkdtemp`), запуск скрипта (`run(script, args, {cwd, env, input})` → `{code, stdout, stderr}`), копирование фикстуры, поддельный `CLAUDE_HOME`. Тесты не пишут вне временных каталогов и не требуют сети (кроме отмеченных `skip` без сети).

## 2. Фикстуры по критериям

### Критерий 1 — чистота (`tests/clean/`)

- `check-clean.test.mjs` запускает `dev/check-clean.mjs` на самом репо: **0 находок** вне `CHANGELOG.md` и файлов из `tests/clean/allow.json`.
- Словарь (регистр не учитывается, кроме слова из трёх заглавных букв): `aiplus | айплюс | ai_plus | AIPLUS_ | miniapp | vibekit | webview | flutter | dart | uikit | ApButton | trello | it\.aiplus | ученик | родител | казах | l10n-ru-kk | mobile-token | ERP` (последнее — целым словом, с регистром). Плюс абсолютные пути пользователя (`[A-Za-z]:\\Users\\`, `/home/<имя>/`, `/Users/<имя>/`) и IP-адреса (кроме `127.0.0.1`, `0.0.0.0`, `::1`, документационных `192.0.2.*`, `198.51.100.*`, `203.0.113.*`).
- Негативные фикстуры `tests/clean/fixtures/` (в обычный прогон check-clean не входят — путь в `skip`): по файлу на слово словаря, файл с путём пользователя, файл с IP. Тест копирует каждый во временный «репо» и ждёт ровно одну находку с именем файла и строкой.
- `allow.json` — карта `{ "<путь>": "<причина>" }`; тест проверяет, что каждый путь из `allow.json` существует и содержит хотя бы одно слово словаря (иначе запись лишняя). Кандидаты на запись: `docs/arch/names.md`, `docs/arch/acceptance.md`, `docs/arch/testing.md`.

### Критерий 2 — ссылки (`tests/links/`)

- Прогон `check-links` на репо: 0 битых (относительные ссылки md, якоря, ссылки `rule:<id>` из `.mjs` → `schema/rules-index.json`, ссылки на файлы «вид из проекта» `.harness/...` → проверяются по структуре копии).
- Негатив: md с битой ссылкой, битым якорем, неизвестным `rule:` в `.mjs` — по одному файлу; ждём красный с именем файла.

### Критерий 3 — каркас (`tests/skeleton/skeleton.test.mjs`)

Пустая папка → `sync-to-project` + копия каркаса из `templates/backend-go` по фикстуре `valid-templates-admin-accounts` и `valid-bot-minimal` → `validate-manifest` и `ah-check` зелёные **без warn**. Windows — обязательно; macOS/Linux — в CI-матрице (или «не проверено» в отчёте, если нет Go в окружении). Тест требует Go и PostgreSQL; нет — `t.skip('не проверено: нет go')`, а не зелёное.

### Критерий 4 — тесты каркаса (`tests/skeleton/*` и тесты внутри `templates/backend-go`)

Тесты каркаса запускаются `go test` из шаблона (`backend/**/_test.go`) и проверяются из `tests/skeleton/go-tests.test.mjs`:

| Что | Проверка |
|---|---|
| конфиг | нет `APP_ENV`/`DATABASE_URL` (и нет `NO_DATABASE`) — выход с кодом 2 и понятным текстом; `NO_DATABASE=1` — запуск без базы |
| healthz | `GET /healthz` = 200 |
| readyz | `GET /readyz` на `127.0.0.1:9090` = 503 без базы, 200 с базой |
| лимитер | N+1-й запрос в окне — 429 |
| auth: хеш | пароль хранится как argon2id (параметры из `guides/auth.md`) |
| auth: cookie | `HttpOnly`, `Secure` (на https), `SameSite=Lax` |
| auth: CSRF | запрос без токена — 403 |
| auth: блок | после N неудач по паре логин+IP — блок; другой IP не блокируется |
| auth: одинаковый ответ | неизвестный логин и неверный пароль — одинаковые тело и код; разница времени ограничена |
| auth: сброс | токен одноразовый (второй раз — отказ) и истекает (по часам теста) |
| 5xx | ошибка обработчика — настоящий 5xx, а не 200; паника не маскируется |
| migrate | `down` вне dev/test отказывает |

### Критерий 5 — негативные фикстуры `ah-check` (`tests/check/`)

Для каждого стека (0.1: `go`) — не менее 5 негативных фикстур: копия минимального проекта + одно внесённое нарушение → `ah-check` красный и в выводе **имя шага**:

| Фикстура | Нарушение | Ожидаемый шаг |
|---|---|---|
| `go-unformatted` | файл не прошёл `gofmt` | `go:format` |
| `go-vet-error` | подозрительная конструкция `vet` | `go:lint` |
| `go-red-test` | падающий тест | `go:test` |
| `go-build-error` | синтаксическая ошибка | `go:types` |
| `go-no-tool` | `PATH` без `go` (подмена окружения) | `go:*` «нет инструмента» (красный) |
| `go-secret` | ключ вида `AKIA…` в коде | `secrets` |
| `go-no-test-pair` | новый `.go` без `_test.go` | `pairing` |
| `go-vuln-expired-exception` | `security-exceptions.yaml` с просроченным сроком | `go:audit` |
| `go-exception-too-long` | срок исключения > 30 дней | `go:audit` |
| `go-audit-offline` | аудит без сети | жёлтый `go:audit` «не проверено»; `ah-check` код 0, `--delivery` код 1 |

Аудит в тестах — через подставной `parse` с записанным выводом govulncheck (без сети).

### Критерий 6 — парность (`tests/pairing/`)

`.go`: код с парным `_test.go` — зелёный; без — красный; тестовые данные и `go.sum` не считаются кодом; удаление кода без теста — зелёное; `.py`/`.php`/`.ts` — заготовки тестов, `skip` до версий 0.2–0.4 (метка в имени теста).

### Критерий 7, 8 — установщик (`tests/install/`)

Описаны в `installer.md` §8. Для критерия 8: `shellcheck install.sh` (в CI ubuntu; локально — `skip`, если нет `shellcheck`).

### Критерий 9 — `doctor` (`tests/unit/doctor.test.mjs`)

Подменённый `PATH`: нет git / Node < 20 / нет gh / нет `go` / `postgres` при `storage postgres` / нет Chrome при `frontend templates` → exit 1 и команда для ОС (по `process.platform`, три варианта проверяются подстановкой). Всё на месте → exit 0. Не требуются при `storage none` (PostgreSQL) и `frontend none` (Chrome).

### Критерий 10 — манифест

12 фикстур и таблица случаев — `manifest.md` §5.

### Критерий 11 — трассировка (`tests/unit/trace.test.mjs`)

Фикстурные `trace.json` и мини-деревья источников: нет записи для `git ls-files` файла; `as-is` не равен источнику после нормализации; файл источника не отображён и не в `dropped`; `TRACE.md` устарел — каждый случай → ненулевой код с указанием. Чистый случай → 0. Публичный режим (`--public`) проверяет только пункты 1 и 4 (источников нет).

### Критерий 12 — `ah-guard` и стоп-хуки (`tests/guard/`, `tests/hooks/`)

Payload — JSON на stdin (`{cwd, tool_name, tool_input}`), код возврата — `2` блокировка, `0` пропуск. Фикстуры:

| Фикстура | Ожидание |
|---|---|
| запись в `.env` (Edit/Write) и `sed -i .env`, `echo >> .env`, `tee .env`, `Set-Content .env` | 2 |
| чтение `.env` через `cat`/`type` | 2 |
| запись в `.harness/scripts/x.mjs`, `cp x .harness/…` | 2 |
| запись в `qa/_lovushka.json` | 2 |
| запись в `secrets/…`, чтение `secrets/qa-user.json` | 2 |
| прямая запись в `00-status.md` | 2 |
| `git push origin main`, `git push` без слова человека | 2 |
| `git commit --no-verify`, `git commit -n` | 2 |
| `git status`, запись в `backend/x.go`, запуск `node .harness/scripts/run.mjs test` | 0 |
| любая из блокирующих команд при `cwd` **вне проекта** (нет `project.yaml` с маркером) | 0 |
| `cwd` внутри чужого проекта (файл `project.yaml` без маркера) | 0 |
| стоп-хуки `ah-stop-check`, `ah-stop-prostymi-slovami`, `ah-stop-ritorika` вне проекта | 0, пустой вывод |

### Критерий 13

Эталонный бриф «список дел со входом» — **отдельный прогон**, не часть `node --test`; требования — `acceptance.md`.

### Критерий 14 — единственный источник (`tests/manifest/single-source.test.mjs`)

`design/profil.md` с полем `languages`, `customer` или `acceptor` → `validate-manifest` красный (E18); `profil.md` без них — зелёный; в шаблонах `templates/` нет этих полей вне `project.yaml`.

### Критерий 15 — гигиена (`tests/clean/hygiene.test.mjs`)

Есть `.gitattributes` со строкой `* text=auto eol=lf`; `Makefile` не обязателен нигде (ни один скрипт/процесс/скилл не вызывает `make`; поиск по тексту); нет абсолютных путей (регулярка по `git ls-files`, кроме `allow.json`).

### Критерий 16 — версия (`tests/unit/version.test.mjs`)

`KIT_VERSION` = `0.1.0`; первая версионная запись `CHANGELOG.md` — `0.1.0`; значение совпадает с `trace.json.version` и с `x-harness` схемы манифеста.

### Прочее (не из критериев, но обязательное)

`tests/unit/status-mark.test.mjs` — допустимые переходы, один `▶`, `done` без proof, атомарность (параллельные вызовы), возобновление по `git log`; `tests/unit/adapter-contract.test.mjs` — `go.mjs` и `templates.mjs` проходят проверку формы интерфейса (`stack-adapter.md`) и наброски `python/php/vite` из `tests/unit/sketches/` тоже проходят (вместимость); `tests/unit/artifacts.test.mjs` — целостность (`artifacts.md` §8).

## 3. CI харнесса (`.github/workflows/harness-ci.yml`)

Триггеры: `push`, `pull_request` в `main`. Матрица ОС: `ubuntu-latest`, `windows-latest`, `macos-latest`; Node 20 и 22.

| Задание | ОС | Что |
|---|---|---|
| `test` | все три, Node 20 и 22 | `actions/setup-go`, PostgreSQL: на ubuntu — системный сервис, на windows/macos — `skip` с пометкой «не проверено: нет PostgreSQL»; голый `node --test` из корня (тесты `skeleton` и `check` без Go — `skip` «не проверено: нет go») |
| `shellcheck` | ubuntu | `shellcheck install.sh` |
| `clean-links-trace` | ubuntu | `node scripts/dev/check-clean.mjs`, `node scripts/check-links.mjs`, `node scripts/dev/trace-check.mjs --public` |

`trace-check` без `--public` (полный, с источниками) — только локально у владельца: источники в публичный CI не попадают.

Правила CI: токены только из `secrets`; права `contents: read`; кэш Go по `go.sum`; нет шагов, зависящих от внутренних адресов.

## 4. Порядок написания (для разработчика)

1. `tests/unit` + `tests/manifest` (опора).
2. `tests/guard`, `tests/hooks`, `tests/install` (поведение вокруг).
3. `tests/check`, `tests/pairing` (ядро проверки).
4. `tests/skeleton` вместе с каркасом (тесты каркаса — часть каркаса).
5. `tests/clean`, `tests/links`, trace — после наполнения репо.

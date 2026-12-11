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
| `tests/unit/` | библиотека `scripts/lib`, `diffSize`, `findProjectRoot`, `status-mark`, адаптеры (контракт v2 и разборщики аудита), `ui-lint` по синтаксисам, `init-env`, `download`, `tools`, `start-local`, `check-steps`, `artifacts.json`, `trace-check`, `rules-index` | 11, 16 и опора для остальных |
| `tests/manifest/` | `validate-manifest` на 13 фикстурах + табличные случаи, миграции схемы | 10 |
| `tests/check/` | `ah-check` на негативных фикстурах; стеки — по каталогам `fixtures/<стек>/` | 5 |
| `tests/pairing/` | `test-pairing` на примерах Go, Python, PHP (`.ts` — с 0.4) | 6 |
| `tests/guard/` | `ah-guard` — фикстуры payload | 12 |
| `tests/hooks/` | стоп-хуки и post-edit хук; поведение вне проекта | 12 |
| `tests/install/` | установщик на поддельном `~/.claude` | 7, 8 |
| `tests/links/` | `check-links` | 2 |
| `tests/clean/` | `dev/check-clean` и `allow.json` | 1, 15 |
| `tests/skeleton/` | каркасы трёх стеков в пустой папке (реестр `stacks/<id>.mjs`), статический паритет, сценарии паритета, вход драйвером QA | 3, 4 |

Общие помощники — `tests/helpers.mjs`: временные каталоги (`mkdtemp`), запуск скрипта (`run(script, args, {cwd, env, input})` → `{code, stdout, stderr}`), копирование фикстуры, поддельный `CLAUDE_HOME`. Тесты не пишут вне временных каталогов и не требуют сети (кроме отмеченных `skip` без сети).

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

Тест параметризован реестром `tests/skeleton/stacks/<id>.mjs` — по файлу на стек, подхватывается по каталогу:

```js
export default { id, template: 'templates/backend-<id>', pages: { layout, login, set_password, home, error },
                 css: '…/app.css', forbidden: [...], csrfField: '_csrf' | '_token', lack?: () => string | null };
```

Для каждого стека: пустая папка → `sync-to-project` + копия каркаса `template` в два варианта — без экрана (`PROJECT_YAML_GO_NONE` из `tests/helpers.mjs` с подменённым языком) и с экраном (`valid-templates-admin-accounts` с подменённым языком) → `validate-manifest` и `ah-check` зелёные **без warn**. С базой — при `AH_TEST_PG_URL`: тесты каркаса идут с `TEST_DATABASE_URL`, пропуск «TEST_DATABASE_URL is not set» считается провалом. Рантайм есть, если адаптер на месте и каждое требование `doctor` без `when` отвечает кодом 0; нет — `t.skip('не проверено: нет uv')`, а не зелёное.

**Статический паритет** — без рантаймов, на всех ОС (задание `core`): признаки стека и lock на месте; `app.css` байт в байт как у Go; набор страниц и метки `data-qa` как у Go; в `.env.example` — имена всех `env.defaults` и `env.generated`; запретных путей (`forbidden`) нет; `ui-lint` по `syntax` чистый.

**Сценарии паритета** — `tests/skeleton/parity/NN-*.json` и раннер `tests/skeleton/parity.test.mjs`; формат — `parity.md` §9. Сценарии без базы обязаны проходить локально; с базой — при `AH_TEST_PG_URL` (свежая база на сценарий). `tests/skeleton/qa-login.test.mjs` — вход драйвером QA через Chrome по каждому стеку (нужны база и Chrome).

**Переключатели** (окружение):

| Переменная | Что делает |
|---|---|
| `AH_ONLY_STACK=<id>[,<id>]` | гонять только эти стеки; `none` — ни одного (задание `core`); пусто — все |
| `AH_REQUIRE_STACK=<id>[,<id>]` | нет рантайма или каркаса этого стека — провал, а не skip (CI) |
| `AH_REQUIRE_DB=1` | нет базы для сценариев и тестов с базой — провал, а не skip (CI ubuntu) |
| `AH_TEST_PG_URL` | строка libpq к серверу PostgreSQL для тестов: свежие базы на сценарий, `TEST_DATABASE_URL` каркасу |
| `AH_TOOLS_PATH_ONLY=1` | ядро ищет инструменты только в PATH, без известных папок `scripts/lib/tools.mjs` (фикстуры `no-tool`) |

### Критерий 4 — тесты каркаса (`tests/skeleton/*` и тесты внутри `templates/backend-<язык>`)

Тесты каркаса — часть каркаса (`go test`, `pytest`, `phpunit`), их запускает шаг `<id>:test` внутри `ah-check` из критерия 3. Одинаковое снаружи поведение сверяют сценарии паритета. Что обязаны покрывать:

| Что | Проверка |
|---|---|
| конфиг | нет `APP_ENV`/`DATABASE_URL` (и нет `NO_DATABASE`) — выход с кодом 2 и понятным текстом; `NO_DATABASE=1` — запуск без базы |
| healthz | `GET /healthz` = 200 |
| готовность | `/readyz` на служебном порту (Go, Python) или `/internal/readyz` за loopback (PHP) = 503 без базы, 200 с базой |
| лимитер | N+1-й запрос в окне — 429 |
| auth: хеш | пароль хранится как argon2id (параметры из `guides/auth.md`) |
| auth: cookie | `HttpOnly`, `Secure` (на https), `SameSite=Lax` |
| auth: CSRF | запрос без токена — 403 (Go, Python) / 419 (PHP) |
| auth: блок | после N неудач по паре логин+IP — блок; другой IP не блокируется |
| auth: одинаковый ответ | неизвестный логин и неверный пароль — одинаковые тело и код; разница времени ограничена |
| auth: сброс | токен одноразовый (второй раз — отказ) и истекает (по часам теста) |
| 5xx | ошибка обработчика — настоящий 5xx, а не 200; паника не маскируется |
| migrate | `down` вне dev/test отказывает |

### Критерий 5 — негативные фикстуры `ah-check` (`tests/check/`)

Фикстуры лежат в `tests/check/fixtures/<стек>/`; `check.test.mjs` обходит стеки по каталогам. У стека — необязательный `_base/` (минимальный проект с lock-файлом) и случаи-оверлеи поверх него; не меньше 5 случаев на стек, `no-tool` обязателен. Каждый случай → `ah-check` красный и в выводе **имя шага**:

| Случай | Нарушение | Ожидаемый шаг |
|---|---|---|
| `deps-fail` | зависимости не ставятся (PHP) | `<стек>:deps`, остальные шаги стека «не запускался» |
| `bad-format` | файл не прошёл форматтер (`gofmt`, `ruff format`, `pint`) | `<стек>:format` |
| `lint-fail` | находка линтера (`go vet`, `ruff check`, `phpstan`) | `<стек>:lint` |
| `types-fail` | ошибка типов (`go build`, `mypy`; у PHP шага нет) | `<стек>:types` |
| `test-fail` | падающий тест | `<стек>:test` |
| `secret-in-code` | ключ в коде (`__SECRET__` подменяется во всех файлах случая) | `secrets` |
| `no-tool` | рантайма нет (`AH_TOOLS_PATH_ONLY=1` и пустой PATH) | `<стек>:*` «нет инструмента» (красный) |

Ожидание задаёт имя случая или `expect.json` (`{"red": "<шаг>"}` или `{"noTool": true}`). Разборщики вывода аудита (govulncheck, pip-audit, composer audit) проверяются unit-тестами адаптеров на записанном выводе без сети (`tests/unit/audit-parser-*.test.mjs`, `tests/unit/adapter-<стек>.test.mjs`); правила исключений `security-exceptions.yaml` (просрочено, дольше 30 дней, дата в будущем) — `tests/unit/audit.test.mjs`. Порядок шагов, обрыв после красного `deps` и шаг `testdb` — `tests/unit/check-steps.test.mjs`.

### Критерий 6 — парность (`tests/pairing/`)

`.go`, `.py`, `.php`: код с парным тестом (`_test.go`; `tests/…/test_*.py`; `tests/Unit|Feature/…Test.php`) — зелёный; без — красный; тестовые данные и lock не считаются кодом; удаление кода без теста — зелёное; `.ts` — заготовка, `skip` до 0.4 (метка в имени теста).

### Критерий 7, 8 — установщик (`tests/install/`)

Описаны в `installer.md` §8. Для критерия 8: `shellcheck install.sh` (в CI ubuntu; локально — `skip`, если нет `shellcheck`).

### Критерий 9 — `doctor` (`tests/unit/doctor.test.mjs`)

Подменённый `PATH`: нет git / Node < 20 / нет gh / нет рантайма стека (`go`; `uv` и `python`; `php` и `php-ext`) / `postgres` при `storage postgres` / нет Chrome при `frontend templates` → exit 1 и команда для ОС (по `process.platform`, три варианта проверяются подстановкой). Проверки `check: 'probe'` (причина — первая строка вывода), `needs` (порядок установки), подстановка `{scripts}` → абсолютный путь `scripts/` работающей копии. Всё на месте → exit 0. Не требуются при `storage none` (PostgreSQL) и `frontend none` (Chrome). Unit-тесты установочных скриптов — `tests/unit/php-setup.test.mjs`, `uv-install.test.mjs`, `download.test.mjs`, `pg-install.test.mjs`.

### Критерий 10 — манифест

13 фикстур и таблица случаев — `manifest.md` §5.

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

`KIT_VERSION` — semver; первая версионная запись `CHANGELOG.md` совпадает с ним; значение совпадает с `trace.json.version`. Номер поднимает сборка выпуска; тест держит согласованность, а не конкретное число.

### Прочее (не из критериев, но обязательное)

`tests/unit/status-mark.test.mjs` — допустимые переходы, один `▶`, `done` без proof, атомарность (параллельные вызовы), возобновление по `git log`; `tests/unit/adapter-contract.test.mjs` — каждый поставляемый адаптер (`go`, `python`, `php`) и фасет `templates` проходят `checkAdapter` (контракт v2, `stack-adapter.md` §1–§2): правило `cmd` (только `go`, `gofmt`, `uv`, `php`, `node`), `run.serve`, объектная форма `env.generated`, поля `doctor`, запреты в `permissions` и `doctor.install`; набросок `vite` из `tests/unit/sketches/` тоже проходит (вместимость для 0.4); `tests/unit/artifacts.test.mjs` — целостность (`artifacts.md` §8).

## 3. CI харнесса (`.github/workflows/harness-ci.yml`)

Триггеры: `push`, `pull_request` в `main`. Действия закреплены по SHA коммита (сверка через `git ls-remote`).

| Задание | ОС | Что |
|---|---|---|
| `core` | ubuntu, windows, macos × Node 20 и 22 | `node --test` с `AH_ONLY_STACK=none`: ядро, манифест, хуки, статический паритет каркасов — без рантаймов стеков |
| `stack` | ubuntu, windows, macos × `go`, `python`, `php`, Node 22 | `setup-go` / `setup-uv` / `setup-php` по SHA; `AH_ONLY_STACK` и `AH_REQUIRE_STACK` = стек; каркас, паритет, фикстуры `check`, парность, контракт адаптера, `start-local`. На ubuntu — PostgreSQL и `AH_TEST_PG_URL`, `AH_REQUIRE_DB=1`: тесты с базой, паритет с базой, вход драйвером QA через Chrome. На windows и macos сценарии с базой не идут |
| `install-smoke` | ubuntu, windows, macos × `python`, `php` | временный проект → `doctor --install` → `doctor` зелёный |
| `images` | ubuntu × `go`, `python`, `php` | `docker build` каждого каркаса |
| `shellcheck` | ubuntu | `shellcheck install.sh` |
| `clean-links-trace` | ubuntu | `node scripts/dev/check-clean.mjs`, `node scripts/check-links.mjs`, `node scripts/dev/trace-check.mjs --public` |

`trace-check` без `--public` (полный, с источниками) — только локально у владельца: источники в публичный CI не попадают.

Правила CI: токены только из `secrets`; права `contents: read`; кэш по lock-файлам (`go.sum`, `uv.lock`, `scripts/package-lock.json`); нет шагов, зависящих от внутренних адресов.

## 4. Порядок написания (для разработчика)

1. `tests/unit` + `tests/manifest` (опора).
2. `tests/guard`, `tests/hooks`, `tests/install` (поведение вокруг).
3. `tests/check`, `tests/pairing` (ядро проверки).
4. `tests/skeleton` вместе с каркасом (тесты каркаса — часть каркаса).
5. `tests/clean`, `tests/links`, trace — после наполнения репо.

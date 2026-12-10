# SQL Server, Oracle, MongoDB, Redis, ClickHouse — короткие карточки

Полных справочников пока нет. Для этих СУБД: **правки только в коде приложения** (N+1, выборка, пачки, неявное приведение в литералах); **DDL и миграции — только находки**. План и онлайн-индексы — `safety.md`. Детали — официальная документация (WebFetch).

## SQL Server
- **Медленные:** Query Store (`sys.query_store_query`, `…_plan`, `…_runtime_stats`, `…_wait_stats`); включён по умолчанию только в новых базах SQL Server 2022+.
- **Parameter sniffing:** план собран под первые значения параметров и плохо работает для других. Лечение — `OPTION (RECOMPILE)`, подсказки и форсирование плана в Query Store, на уровне совместимости 160 — Parameter Sensitive Plan optimization. Всё это C.
- **Неявное преобразование:** при сравнении побеждает тип с более высоким приоритетом — `nvarchar`-параметр против `varchar`-колонки даёт `CONVERT_IMPLICIT` и скан → тип параметра как у колонки (A в коде, если драйвер позволяет указать тип).
- `OFFSET … FETCH` на глубоких страницах — keyset (C); row-value сравнения не поддерживаются — переписывать через `OR`.
- Онлайн-индексы — только Enterprise (`safety.md`).

## Oracle
- **Медленные:** `V$SQL`; AWR / ASH / ADDM (`DBA_HIST_*`, `V$ACTIVE_SESSION_HISTORY`) — только при лицензии Diagnostics Pack.
- **Литералы вместо bind-переменных:** каждый уникальный литерал — новый курсор и дорогой hard parse → bind-переменные (A в коде приложения). `CURSOR_SHARING=FORCE` — костыль на уровне сервера, находка.
- `IN`-список ограничен 1000 элементами до 21c (с 23ai — 65 535) — пачки, по правилам `universal.md` (A только для `SELECT` без сортировки, лимита и агрегата по всему списку).
- Функция над колонкой → function-based индекс (C).
- Статистика собирается автоматически в окнах обслуживания; ручной сбор — `DBMS_STATS`, не `ANALYZE` (находка).
- Пагинация: `FETCH FIRST` (12c+), до 12c — `ROWNUM`; row-value диапазоны не поддерживаются.

## MongoDB
- **План:** `explain("executionStats")` — смотреть `totalKeysExamined` и `totalDocsExamined` против `nReturned` (здоровое — близко); `COLLSCAN` — нет индекса; `SORT` — сортировка в памяти; покрытый запрос — `IXSCAN` без `FETCH`.
- **Порядок ключей составного индекса — ESR:** Equality → Sort → Range. `$ne`, `$nin`, `$regex` — диапазонные. `$in` вместе с `.sort()`: до 200 элементов ведёт себя как равенство, от 201 — как диапазон (порог может меняться между версиями); без сортировки `$in` — равенство.
- N+1 из приложения (`find` в цикле) → `$in` по ключам или `$lookup` (A, если результат тот же).
- Запрос без проекции тянет весь документ → проекция (A при прослеженных потребителях).
- `skip()` на глубоких страницах → keyset по `_id` (C).
- Профайлер уровня 2 на проде вреден.
- Проверка «результат не изменился» — сравнить `count` / выборку до и после.

## Redis
- Планировщика нет: смотреть **сложность команды** в документации.
- `KEYS pattern` в коде приложения → `SCAN` с `MATCH` / `COUNT` или отдельное множество ключей (C — `SCAN` может вернуть элемент дважды и не даёт атомарного снимка: ключи, добавленные или удалённые во время обхода, могут попасть или нет; `KEYS` атомарен).
- `HGETALL`, `SMEMBERS`, `LRANGE 0 -1` на больших структурах — O(N), блокируют однопоточный сервер → `HSCAN` / `SSCAN`, постраничное чтение (C — меняется порядок и консистентность).
- Много одиночных команд подряд → pipelining **тех же команд** (A). `MGET` / `MSET` — C: в Redis Cluster ключи из разных слотов дают `CROSSSLOT` (тесты на одиночном Redis зелёные), а `MSET` не умеет TTL — цикл `SET k v EX 60` им не заменить.
- `DEL` больших ключей → `UNLINK` (освобождение памяти в фоне) (A).
- Массовое истечение TTL в одну секунду → случайный разброс TTL (C).
- Медленные — `SLOWLOG GET`; задержки — `LATENCY`; размер ключа — `MEMORY USAGE key`.

## ClickHouse
- **Первичный ключ разреженный:** одна метка на гранулу (8192 строки), не уникален. Колонки `ORDER BY` / ключа — по возрастанию кардинальности; фильтр по первой колонке быстрый, по следующим — хуже. Изменить ключ — пересоздать таблицу (C).
- **Мелкие вставки:** пачки от 1 000, лучше 10 000–100 000 строк, около одной вставки в секунду; иначе «too many parts». Или `async_insert=1, wait_for_async_insert=1` (C — настройка). Пачки в коде приложения — C: меняется поведение при ошибке (теряется вся пачка).
- `FINAL` — слияние на лету, дорого → дедупликация агрегатом в запросе (C — меняет запрос по смыслу).
- Data skipping index помогает, только если значения коррелируют с ключом или редки; если значение есть почти в каждом блоке — бесполезен.
- Медленные — `system.query_log` (`query_duration_ms`, `read_rows`, `memory_usage`); проверка индексов — `EXPLAIN indexes = 1`.

Источники: https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/, https://redis.io/docs/latest/commands/mset/, https://docs.oracle.com/en/database/oracle/oracle-database/23/sqlrf/Expression-Lists.html, https://learn.microsoft.com/en-us/sql/relational-databases/performance/monitoring-performance-by-using-the-query-store, https://learn.microsoft.com/en-us/sql/relational-databases/performance/parameter-sensitivity-plan-optimization, https://learn.microsoft.com/en-us/sql/t-sql/data-types/data-type-conversion-database-engine, https://docs.oracle.com/en/database/oracle/oracle-database/19/tgsql/sql-processing.html, https://docs.oracle.com/en/database/oracle/oracle-database/19/tgsql/gathering-optimizer-statistics.html, https://www.mongodb.com/docs/manual/reference/explain-results/, https://www.mongodb.com/docs/manual/tutorial/equality-sort-range-rule/, https://redis.io/docs/latest/commands/keys/, https://redis.io/docs/latest/commands/scan/, https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/, https://redis.io/docs/latest/commands/unlink/, https://clickhouse.com/docs/guides/best-practices/sparse-primary-indexes, https://clickhouse.com/docs/best-practices/selecting-an-insert-strategy, https://clickhouse.com/docs/sql-reference/statements/select/from, https://clickhouse.com/docs/optimize/skipping-indexes.

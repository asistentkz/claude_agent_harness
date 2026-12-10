# Безопасность: что можно на проде, что только на копии, онлайн-индексы

Ошибка в этом файле — это простой или потеря данных. Правило по умолчанию: **всё, что здесь не подтверждено явно, считать выполняющим запрос и опасным.** Файл в бюджет справочников не входит и грузится всегда, если затронута БД.

## Общие правила
1. В харнессе к базе не подключаться ни в каком режиме (`SKILL.md`, «Почему без подключения к базе»). Тесты проекта запускать можно — в том числе ходящие в тестовую базу. Строки подключения и пароли не читать из `.env` и не печатать.
2. Таблица планов ниже — справка: что выполняет запрос, а что нет. Нужна, чтобы правильно написать находку и текст миграции, а не чтобы гонять планы.
3. Если план всё же снимают люди вне харнесса: без выполнения — можно. План с выполнением для `SELECT` — внутри `BEGIN READ ONLY` / `START TRANSACTION READ ONLY` (SELECT с volatile-функцией тоже может писать). DML под планом — только внутри `BEGIN … ROLLBACK` на непродовой базе. Внешние эффекты (последовательности, триггеры с HTTP, запись в другие базы) откат **не отменяет**. **MySQL / MariaDB:** изменения в нетранзакционных таблицах (MyISAM, MEMORY, Aria) `ROLLBACK` не откатывает — перед DML под планом проверить `ENGINE` (`SHOW CREATE TABLE`); нетранзакционная таблица → только копия базы. Любой DDL в транзакции MySQL делает неявный COMMIT.
4. Никаких DDL при анализе. Индексы и изменения схемы — только через файл миграции, только онлайн-способом этой СУБД.
5. Удаление индексов, колонок, таблиц, данных, `TRUNCATE`, `VACUUM FULL`, `OPTIMIZE TABLE`, перестроение таблиц — всегда C с готовым текстом и способом отката.
6. Миграция, уже применённая где-либо, не правится — только новая миграция поверх (C).
7. Каждая правка миграции: есть откат (`down`), указан ожидаемый уровень блокировки, DDL не смешан с массовым обновлением данных в одной транзакции.

## План запроса: выполняет или нет

| СУБД | Без выполнения | С выполнением | DML под выполнением |
|---|---|---|---|
| PostgreSQL | `EXPLAIN` | `EXPLAIN (ANALYZE, BUFFERS)` | **выполняется по-настоящему** → `BEGIN; EXPLAIN ANALYZE …; ROLLBACK;` |
| MySQL 8.x | `EXPLAIN` | `EXPLAIN ANALYZE` (только формат TREE) | SELECT и многотабличные UPDATE / DELETE; записи **считать применяемыми** (документация не уточняет) → `BEGIN … ROLLBACK` на транзакционных таблицах или копия |
| MariaDB | `EXPLAIN` | `ANALYZE <stmt>` | `ANALYZE UPDATE/DELETE` **реально меняет данные** |
| SQLite | `EXPLAIN QUERY PLAN` — не выполняет. Исключение: PRAGMA, срабатывающие при подготовке, выполняются и под EXPLAIN — к PRAGMA не применять | — | — |
| SQL Server | `SET SHOWPLAN_XML ON` / Estimated plan | `SET STATISTICS XML ON` / Actual plan | выполняется → `BEGIN TRAN … ROLLBACK` |
| Oracle | `EXPLAIN PLAN FOR …` | `DBMS_XPLAN.DISPLAY_CURSOR(format => 'ALLSTATS LAST')` по выполненному; фактические строки (A-Rows) — только если запрос шёл с `/*+ GATHER_PLAN_STATISTICS */` или `STATISTICS_LEVEL=ALL` | — |
| MongoDB | `explain("queryPlanner")` | `explain("executionStats")` | update / delete / findAndModify изменения **не применяют**, но предикат выполняется (нагрузка); с `$out` в пайплайне `executionStats` отклоняется ошибкой |
| Redis | планировщика нет — сложность команды в документации | — | — |
| ClickHouse | `EXPLAIN`, `EXPLAIN PLAN`, `EXPLAIN indexes = 1` | `EXPLAIN ANALYZE` | — |

## Онлайн-создание индекса на существующей таблице (всегда C)

| СУБД | Как | Ограничения и ловушки |
|---|---|---|
| PostgreSQL | `CREATE INDEX CONCURRENTLY` **без** `IF NOT EXISTS` | нельзя внутри транзакции — у мигратора нужен режим без транзакции (`postgres.md`); одна такая сборка на таблицу; на партиционированной таблице — по партициям, затем основная таблица; ждёт старые транзакции; `lock_timeout` при ожидании = сбой; **любой сбой оставляет INVALID-индекс**, который тормозит запись и не используется; `IF NOT EXISTS` при повторе молча «успешен» на INVALID-индексе. Детали — `postgres.md` |
| MySQL 8.x | `SET SESSION lock_wait_timeout = 5;` затем `ALTER TABLE t ADD INDEX i (c), ALGORITHM=INPLACE, LOCK=NONE` | оба параметра явно — тогда неподдерживаемая операция даст ошибку, а не тихую блокирующую копию. Короткая эксклюзивная блокировка метаданных в начале и конце: пока `ALTER` её ждёт, **все новые запросы к таблице стоят в очереди за ним**, а `lock_wait_timeout` по умолчанию — год → таймаут обязателен, при ошибке — повтор. Падает, если DML за время сборки превысил `innodb_online_alter_log_max_size`. На репликах выполняется после мастера — лаг на время сборки. Большие таблицы — gh-ost / pt-online-schema-change |
| MariaDB | то же: `lock_wait_timeout` + `ALGORITHM=INPLACE, LOCK=NONE` | FULLTEXT / SPATIAL — максимум `LOCK=SHARED`; та же очередь за блокировкой метаданных; место во временной папке до размера таблицы |
| SQLite | онлайн-режима нет | `CREATE INDEX` блокирует запись, писатель один → окно обслуживания |
| SQL Server | `CREATE INDEX … WITH (ONLINE = ON)` | **только Enterprise** (и Developer / Evaluation, Azure SQL); на Standard / Express любое создание индекса блокирующее → окно обслуживания; `WAIT_AT_LOW_PRIORITY`, resumable |
| Oracle | `CREATE INDEX … ONLINE` | **только Enterprise Edition** — на SE2 ошибка ORA-00439 → окно обслуживания. Обычный DML во время сборки разрешён — в этом смысл ONLINE; ошибку даёт только parallel DML (`ENABLE PARALLEL DML`) |
| MongoDB | `createIndex` | эксклюзивная блокировка в начале и конце; в репликасете сборка на всех узлах, зависит от `commitQuorum` — недоступный голосующий узел подвешивает сборку; под нагрузкой записи — дольше |
| ClickHouse | `ALTER TABLE … ADD INDEX` (только метаданные, для новых данных) | `MATERIALIZE INDEX` — мутация по всей таблице → по партициям и вне пика |

## Поиск медленных запросов — только чтение

| СУБД | Где смотреть |
|---|---|
| PostgreSQL | `pg_stat_statements` (`total_exec_time`, `mean_exec_time`, `calls`, `rows` — в PG13+ именно `*_exec_time`); `auto_explain`, `log_min_duration_statement` — настройки сервера, только находка |
| MySQL / MariaDB | slow query log (`long_query_time`), `performance_schema.events_statements_summary_by_digest` |
| SQL Server | Query Store (`sys.query_store_*`) — на 2016–2019 по умолчанию выключен |
| Oracle | `V$SQL`. AWR и ASH (`DBA_HIST_*`, `V$ACTIVE_SESSION_HISTORY`) — **только при лицензии Diagnostics Pack**: без неё не запрашивать |
| MongoDB | профайлер уровня 1 с высоким `slowms` (уровень 2 на проде вреден) |
| Redis | `SLOWLOG GET`, `LATENCY` |
| ClickHouse | `system.query_log` (`query_duration_ms`, `read_rows`, `memory_usage`) |

## Что не делать никогда
- Нагрузочные тесты и массовые прогоны запросов на проде.
- Профайлер уровня «всё» (MongoDB level 2, `log_min_duration_statement = 0`) на проде.
- `KEYS *` в Redis на проде.
- Ручное вмешательство в статистику оптимизатора (`sqlite_stat1`, `pg_statistic`).

Источники: https://www.postgresql.org/docs/current/sql-explain.html, https://www.postgresql.org/docs/current/sql-createindex.html, https://dev.mysql.com/doc/refman/8.4/en/explain.html, https://dev.mysql.com/doc/refman/8.4/en/commit.html, https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-operations.html, https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-failure-conditions.html, https://mariadb.com/kb/en/analyze-statement/, https://mariadb.com/kb/en/innodb-online-ddl-overview/, https://www.sqlite.org/lang_explain.html, https://www.sqlite.org/eqp.html, https://learn.microsoft.com/en-us/sql/relational-databases/indexes/perform-index-operations-online, https://docs.oracle.com/en/database/oracle/oracle-database/19/sqlrf/CREATE-INDEX.html, https://docs.oracle.com/en/database/oracle/oracle-database/19/dblic/Licensing-Information.html, https://www.mongodb.com/docs/manual/core/index-creation/, https://www.mongodb.com/docs/manual/reference/method/db.collection.explain/, https://clickhouse.com/docs/sql-reference/statements/explain; PlanetScale database-skills (MIT) — правило про INVALID-индекс и явные `ALGORITHM` / `LOCK`.

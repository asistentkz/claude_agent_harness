# MySQL 8.x и MariaDB

Безопасность плана и онлайн-DDL — `safety.md`. Отличия MariaDB отмечены отдельно.

## Чтение плана
- `EXPLAIN` (без выполнения): `type=ALL` — полный проход; `key=NULL` — индекс не выбран; `rows` — оценка просмотренных строк; `Extra: Using filesort` / `Using temporary` — сортировка или временная таблица; `Using index` — покрывающий индекс.
- Одного `type` мало: `index` — это полный проход по индексу, не поиск.
- `EXPLAIN ANALYZE` (MySQL 8.0.18+, только формат TREE) **выполняет запрос** — только по правилам `safety.md`.
- MariaDB: `ANALYZE <stmt>` даёт `r_rows` и `r_filtered` (фактические значения); `ANALYZE UPDATE/DELETE` меняет данные.

## Поиск медленных (только чтение)
```sql
-- топ по суммарному времени (SUM_TIMER_WAIT в пикосекундах)
SELECT DIGEST_TEXT, COUNT_STAR, ROUND(SUM_TIMER_WAIT/1e12, 2) AS total_s,
       SUM_ROWS_EXAMINED, SUM_NO_INDEX_USED
FROM performance_schema.events_statements_summary_by_digest
ORDER BY SUM_TIMER_WAIT DESC LIMIT 20;
```
Slow log: `slow_query_log`, `long_query_time` (по умолчанию 10 с), `log_queries_not_using_indexes`; разбор — `mysqldumpslow -s t -t 10` или `pt-query-digest`. Включение и настройки — сервер, только находка. MariaDB 10.11+: переменные `log_slow_query`, `log_slow_query_time`.

## Типовые ловушки

| Признак | Почему | Правка | Класс |
|---|---|---|---|
| `varchar_col = 123` (число) | сравнение идёт как double, индекс не используется; совпадают `'0123'`, `'123 '`, `'123abc'` | `varchar_col = '123'` | **C** — неканонические значения перестанут находиться |
| `int_col = '123'` (строка-число) | лишнее приведение | `int_col = 123` | A |
| Индекс `(a, b, c)`, условие только по `b` | работает только левый префикс | индекс под реальное условие | по правилам миграций |
| `last_name = ? OR first_name = ?` | один индекс не помогает | `UNION ALL` с исключением пересечения | C |
| Сравнение `DATETIME`-колонки с константой в `IN()` | константы в `IN` не приводятся | явные литералы нужного типа | C — правка меняет «не совпадает» на «совпадает», это исправление логики |
| JOIN по колонкам с разной кодировкой или collation | неявное преобразование, индекс не работает | выровнять типы (миграция) | C |
| `ORDER BY` по колонкам с разным направлением | до 8.0 индекс не помогает; в 8.0 есть индексы с `DESC` | индекс с нужными направлениями | по правилам миграций |
| `INSERT … SELECT` по большой таблице | широкие блокировки в InnoDB | пачками | C |
| `SELECT … FOR UPDATE` без индекса по условию | блокирует диапазон или всю таблицу | индекс по условию | C |
| `COUNT(*)` по большой InnoDB-таблице ради «есть ли» | InnoDB не хранит точный счётчик | `EXISTS` / `LIMIT 1` | A |
| `AUTO_INCREMENT INT` на растущей таблице | переполнение | `BIGINT UNSIGNED` | находка |

## Онлайн-DDL — уровни
- `ALGORITHM=INSTANT` (8.0.12+): только метаданные — например, добавить колонку в конец, сменить дефолт. Если INSTANT невозможен — ошибка, а не тихий откат к COPY.
- `ALGORITHM=INPLACE, LOCK=NONE`: добавление вторичного индекса, многие изменения без перестройки таблицы.
- `ALGORITHM=COPY`: полная копия таблицы с блокировкой записи — на большой таблице это часы. Никогда без явного решения человека (C).
- **Всегда писать `ALGORITHM` и `LOCK` явно** — иначе MySQL может молча выбрать более блокирующий способ.
- **Перед `ALTER` — `SET SESSION lock_wait_timeout = 5`** (или значение проекта), при ошибке — повтор. Даже онлайн-DDL берёт короткую эксклюзивную блокировку метаданных в начале и в конце. Пока `ALTER` её ждёт за долгим запросом, **все новые запросы к таблице встают в очередь за ним**, а по умолчанию `lock_wait_timeout` — год. Это прямой путь к простою.
- Если DML за время сборки превысил `innodb_online_alter_log_max_size`, `ALTER` падает (`DB_ONLINE_LOG_TOO_BIG`) — на горячих таблицах запускать вне пика.
- На репликах `ALTER` выполняется после завершения на мастере — лаг репликации примерно на время сборки.
- В нетранзакционных таблицах (MyISAM, MEMORY, Aria) `ROLLBACK` ничего не откатывает — см. `safety.md`.
- Для больших таблиц без окна — gh-ost / pt-online-schema-change (нужен первичный ключ). Это C.

## Прочее
- Без первичного ключа InnoDB использует скрытый — онлайн-инструменты и репликация работают хуже. Нет PK — находка.
- `utf8` в MySQL — это 3-байтовая кодировка; `utf8mb4` нужна для эмодзи. Смена кодировки — перестройка таблицы (C).

Источники: https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-failure-conditions.html, https://dev.mysql.com/doc/refman/8.4/en/commit.html, https://dev.mysql.com/doc/refman/8.4/en/explain.html, https://dev.mysql.com/doc/refman/8.4/en/slow-query-log.html, https://dev.mysql.com/doc/refman/8.4/en/performance-schema-statement-summary-tables.html, https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-operations.html, https://dev.mysql.com/doc/refman/8.4/en/type-conversion.html, https://dev.mysql.com/doc/refman/8.4/en/multiple-column-indexes.html, https://mariadb.com/kb/en/analyze-statement/, https://mariadb.com/kb/en/slow-query-log-overview/; planetscale/database-skills `mysql` (MIT) — идеи пересказаны своими словами.

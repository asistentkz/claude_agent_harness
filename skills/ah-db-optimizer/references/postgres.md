# PostgreSQL

Безопасность плана и онлайн-индексов — `safety.md`. Здесь — диагностика, типовые правки, миграции.

## Чтение плана (`EXPLAIN (ANALYZE, BUFFERS)` — только по правилам `safety.md`)
- Начинать с узла, где больше всего времени или строк.
- **Оценка против факта** (`rows=` против `actual rows=`) расходится на порядок → устаревшая статистика (находка: `ANALYZE таблица`) или коррелированные колонки (`CREATE STATISTICS` — C).
- `Seq Scan` по большой таблице с селективным фильтром → нет подходящего индекса.
- `Rows Removed by Filter` велико → индекс не по тем колонкам или не в том порядке.
- `Sort Method: external merge Disk` → сортировка не влезла в `work_mem` (настройка — находка) или нужен индекс под `ORDER BY`.
- `Nested Loop` с большим числом повторов внутреннего узла → нет индекса на стороне соединения.
- `Index Only Scan` с большим `Heap Fetches` → visibility map устарела, таблица давно не вакуумировалась (находка).

## Диагностические запросы (только чтение)
```sql
-- топ по суммарному времени (PG13+); round(double, int) не существует — приводить к numeric
SELECT calls, round(total_exec_time::numeric) AS total_ms, round(mean_exec_time::numeric, 1) AS mean_ms,
       rows, left(query, 120)
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 20;

-- таблицы, которые часто читаются полным проходом
SELECT relname, seq_scan, seq_tup_read, idx_scan, n_live_tup
FROM pg_stat_user_tables WHERE seq_scan > 0 ORDER BY seq_tup_read DESC LIMIT 20;

-- неиспользуемые индексы — кандидаты на удаление, это всегда C
SELECT s.relname, s.indexrelname, s.idx_scan, pg_size_pretty(pg_relation_size(s.indexrelid))
FROM pg_stat_user_indexes s JOIN pg_index i ON i.indexrelid = s.indexrelid
WHERE s.idx_scan = 0
  AND NOT i.indisunique AND NOT i.indisprimary
  AND NOT i.indisexclusion AND NOT i.indisreplident AND i.indisvalid
ORDER BY pg_relation_size(s.indexrelid) DESC;

-- INVALID-индексы (после сбоя CREATE INDEX CONCURRENTLY — или сборка идёт прямо сейчас!)
SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;
```
- `idx_scan` копится с последнего сброса (`pg_stat_database.stats_reset`; в PG16+ — колонка `last_idx_scan`) и не учитывает реплики. Перед вердиктом «не используется» — проверить и то и другое.
- INVALID-индекс может быть сборкой, которая идёт сейчас (`pg_stat_progress_create_index`) — не удалять живую сборку.

## Типовые правки

| Признак | Правка | Класс |
|---|---|---|
| `WHERE lower(email) = …` при обычном индексе | индекс по выражению `(lower(email))` | по правилам индексов (`universal.md`) |
| Фильтр по малой доле строк (`status = 'pending'`, `deleted_at IS NULL`) | частичный индекс | то же |
| Нужны колонки только из индекса | покрывающий индекс `INCLUDE (…)` (PG11+) | то же |
| `IN (…)` с тысячами литералов | `= ANY($1)` с массивом-параметром | A |
| CTE, используемый один раз, на PG < 12 | материализуется всегда → подзапрос | A, кроме data-modifying CTE (`WITH … AS (INSERT/UPDATE … RETURNING)`) и CTE с volatile-функциями (`random()`, `nextval()`, `clock_timestamp()`) — там C. На PG12+ встраивается сам |
| `count(*)` по огромной таблице ради «есть ли записи» | `EXISTS` / `LIMIT 1` | A |
| Пачечная вставка | `INSERT … VALUES (…), (…)` / `COPY` / `unnest` | по `universal.md` «Запись пачками»; `ON CONFLICT DO UPDATE` с дублем ключа внутри пачки падает |
| Массовый `UPDATE` / бэкфилл одной транзакцией | пачками по ключу с паузами | C |
| `jsonb` фильтруется без индекса | GIN-индекс (`jsonb_path_ops` для `@>`) | C |
| Длинные транзакции, `idle in transaction` | закрывать до внешних вызовов | C |

## Миграции — уровни блокировки (все правки на существующих таблицах — C)

| Операция | Блокировка / эффект | Безопасный путь |
|---|---|---|
| `CREATE INDEX` | SHARE — блокирует запись на всё время сборки | `CREATE INDEX CONCURRENTLY` |
| `DROP INDEX` | ACCESS EXCLUSIVE | `DROP INDEX CONCURRENTLY` |
| `ADD CONSTRAINT … UNIQUE` / `PRIMARY KEY` | строит индекс под ACCESS EXCLUSIVE | `CREATE UNIQUE INDEX CONCURRENTLY`, затем `ADD CONSTRAINT … UNIQUE USING INDEX` |
| `ADD FOREIGN KEY` | проверяет все строки под блокировкой | `ADD CONSTRAINT … NOT VALID`, затем отдельно `VALIDATE CONSTRAINT` (SHARE UPDATE EXCLUSIVE — запись не блокирует) |
| `SET NOT NULL` на существующей колонке | полный проход под ACCESS EXCLUSIVE | `CHECK (col IS NOT NULL) NOT VALID` → `VALIDATE` → `SET NOT NULL` (PG12+ использует проверенный CHECK) → удалить CHECK |
| `ADD COLUMN … DEFAULT <константа>` | PG11+ мгновенно | — |
| `ADD COLUMN … DEFAULT <volatile>` (`now()`, `random()`) | перезапись таблицы | колонка без DEFAULT + бэкфилл пачками |
| `ALTER COLUMN TYPE` | перезапись таблицы (кроме расширения `varchar(n)`) | новая колонка + бэкфилл + переключение |

- В начале миграции со схемными изменениями — `SET lock_timeout = '5s'` (или значение проекта), иначе `ALTER` встанет в очередь за долгим запросом и заблокирует всех за собой.
- **`lock_timeout` + `CREATE INDEX CONCURRENTLY`:** таймаут = сбой сборки = INVALID-индекс. Поэтому CIC пишется **без `IF NOT EXISTS`**, а после любого сбоя — `DROP INDEX CONCURRENTLY` (тоже вне транзакции) или `REINDEX INDEX CONCURRENTLY` (PG12+) и повтор. В `down` — тоже `CONCURRENTLY`.

## Мигратор без транзакции — для `CONCURRENTLY`
CIC не работает внутри транзакции, а большинство миграторов оборачивают миграцию в транзакцию. CIC должен быть **единственным оператором** в своей миграции, плюс флаг мигратора:
- Goose: `-- +goose NO TRANSACTION`
- golang-migrate: отдельный файл с одним оператором (многооператорный файл выполняется как неявная транзакция)
- Laravel: `public $withinTransaction = false;` + `DB::statement('CREATE INDEX CONCURRENTLY …')` — на PostgreSQL Laravel сам оборачивает миграцию в транзакцию
- Rails: `disable_ddl_transaction!`; Django: `atomic = False`
- Knex: `exports.config = { transaction: false }`; TypeORM: `transaction = "none"`
- Flyway: `executeInTransaction=false`; Liquibase: `runInTransaction="false"`
- Alembic: `with op.get_context().autocommit_block():`; Ecto: `@disable_ddl_transaction true` + `@disable_migration_lock true`
- Prisma: миграции идут в транзакции; поддержка CIC зависит от версии — проверить версию проекта, иначе находка

Источники: https://www.postgresql.org/docs/current/sql-explain.html, https://www.postgresql.org/docs/current/pgstatstatements.html, https://www.postgresql.org/docs/current/sql-createindex.html, https://www.postgresql.org/docs/current/sql-altertable.html, https://www.postgresql.org/docs/current/explicit-locking.html, https://www.postgresql.org/docs/current/catalog-pg-index.html, https://www.postgresql.org/docs/current/functions-math.html, https://www.postgresql.org/docs/current/queries-with.html; supabase/agent-skills и planetscale/database-skills (MIT) — идеи пересказаны своими словами.

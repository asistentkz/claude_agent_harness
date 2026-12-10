# Python

## Профиль
- `python -m cProfile -o out.prof script.py` → `pstats` (`sort_stats("cumulative")`). Детерминированный, для dev и CI.
- `py-spy record -o profile.svg -- python script.py` / `py-spy top` — сэмплирующий, внешний процесс. Attach к PID требует root / `SYS_PTRACE`; в рамках скилла к живому серверу не подключаться.
- Python 3.15+: `python -m profiling.sampling run script.py`.
- Память: `tracemalloc` (`take_snapshot()`, `compare_to(..., 'lineno')`).

## Замер
- `python -m pyperf timeit ...` → `pyperf compare_to ref.json new.json --table` (t-тест, «not significant»). `pyperf system tune` снижает шум.
- pytest-benchmark: `pytest --benchmark-save=base`, затем `pytest --benchmark-compare --benchmark-compare-fail=mean:5%`.
- `timeit` для микрофрагментов: брать минимум, а не среднее.

## Антипаттерны

| Признак | Правка | Класс |
|---|---|---|
| `x in some_list` внутри цикла | `set` / `dict`, построенные один раз | A, если элементы хешируемые и равенство то же; при дублях в `dict` — C |
| Явный цикл со `append` для простого преобразования | comprehension / генератор / builtins (`sum`, `map`, `any`) | B |
| `s += x` в цикле | `"".join(parts)` | B (CPython частично оптимизирует, нужен замер) |
| Сортировка через `cmp` | `key=` | B |
| CPU-тяжёлая работа в потоках (GIL) | `ProcessPoolExecutor` / `multiprocessing` | C |
| ORM-запрос в цикле (Django, SQLAlchemy) | `select_related` / `prefetch_related` / `selectinload` — зона `ah-db-optimizer` | по `ah-db-optimizer` |
| Повторные атрибутные поиски в очень горячем цикле | локальное имя (`append = lst.append`) | B |
| Синхронный `requests` внутри `async def` | асинхронный клиент (`httpx.AsyncClient`, `aiohttp`) | C — другие таймауты по умолчанию, редиректы и классы исключений: `except requests.RequestException` перестанет ловить ошибки |

Источники: https://docs.python.org/3/library/profile.html, https://github.com/benfred/py-spy, https://docs.python.org/3/library/tracemalloc.html, https://pyperf.readthedocs.io/en/latest/cli.html, https://pytest-benchmark.readthedocs.io/en/latest/usage.html, https://docs.python.org/3/library/timeit.html, https://www.python-httpx.org/compatibility/.

# PHP

## Профиль
- Xdebug: `xdebug.mode=profile`, `xdebug.start_with_request=trigger` + `XDEBUG_TRIGGER` (иначе профилируется каждый запрос и файлы огромные). Вывод Cachegrind → KCacheGrind / QCacheGrind / PhpStorm. Только на машине вайбкодера.
- SPX: `SPX_ENABLED=1 php script.php` (плоский профиль в STDERR), `SPX_REPORT=full` для веб-UI. Сам проект называет себя не production-ready.
- На проде профайлеры не включать.

## Замер
- phpbench: классы `*Bench`, методы `bench*`, `@Revs`, `@Iterations`; `./vendor/bin/phpbench run tests/Benchmark --report=aggregate`. rstdev > 2% — замер шумный.

## Антипаттерны

| Признак | Правка | Класс |
|---|---|---|
| N+1 в ORM: связь читается в цикле (Eloquent, Doctrine) | eager loading — зона `ah-db-optimizer` (там же ловушка Doctrine `setMaxResults` + fetch-join) | по `ah-db-optimizer` |
| Одинаковый дорогой вызов дважды в одной функции | локальная переменная | A, если между вызовами нет записи и вызов чистый |
| `in_array` / `array_search` внутри цикла по второму массиву | `array_flip` один раз → `isset($map[$key])` | A, только если значения — уникальные строки или целые и поиск уже строгий (`in_array(..., true)`). Иначе C: `array_flip` при дублях берёт последний ключ, пропускает null / float / bool с предупреждением (во фреймворках — исключение), нестрогое сравнение `"01" == "1"` теряется |
| `require_once` / `include_once` или файл только с объявлениями внутри цикла | вынести за цикл | A. Обычный `include` в цикле — это шаблон строки, **не трогать** |
| `file_get_contents($url)` без таймаута (по умолчанию 60 с) | stream context с таймаутом или HTTP-клиент проекта | C |
| Конкатенация строк в цикле | `implode` по массиву частей | B |
| OPcache выключен, `opcache.validate_timestamps=1` на проде, JIT без замера | php.ini — инфраструктура | только находка |

Laravel в dev: `Model::preventLazyLoading(! app()->isProduction())` ловит N+1 — предложить как находку, не включать самому.

Источники: https://xdebug.org/docs/profiler, https://github.com/NoiseByNorthwest/php-spx, https://phpbench.readthedocs.io/en/latest/quick-start.html, https://www.php.net/manual/en/opcache.configuration.php, https://www.php.net/manual/en/function.array-flip.php, https://laravel.com/docs/12.x/eloquent-relationships#eager-loading.

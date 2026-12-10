# Замер «до/после» — только для правок класса B

Правила из `method.md` §5 применяются всегда. Здесь — как их выполнить. Конкретная команда для языка — в языковом справочнике.

## Когда замер вообще возможен
- В проекте уже есть бенчмарк или команда замера, и она покрывает изменяемый код.
- Замер идёт только на машине вайбкодера. **Не на сервере**: нагрузочные прогоны на живом сервере запрещены.
- Своего бенчмарка ради правки не писать.

## Правила корректного замера
1. **Сборка как на проде:** release / optimized build (Rust `--release`, BenchmarkDotNet только Release, PHP с OPcache).
2. **Прогрев** перед замером — обязателен для JIT-рантаймов (JVM, .NET, V8, PyPy, PHP JIT).
3. **Число прогонов зафиксировать заранее:** не меньше 10, лучше 20. Не добавлять прогоны, пока результат не станет «значимым».
4. **Чередовать «до» и «после»** или гонять их подряд в одном окружении; машина в покое, без параллельных тяжёлых задач.
5. **Не дать компилятору выбросить работу:** результат вычисления должен использоваться (JMH — return / Blackhole, mitata — `do_not_optimize`, Go — сохранить в переменную пакета).
6. **Сравнивать статистикой, а не одним числом:** медиана и разброс или доверительный интервал, тест значимости.
7. **Порог:** 2% на целом сценарии по умолчанию; если разброс больше — порог равен разбросу. Ниже порога или незначимо — откат.
8. **Записывать** инструмент, число прогонов, медиану до и после, разброс.

## Инструменты сравнения по языкам

| Язык | Замер | Сравнение со статистикой |
|---|---|---|
| Go | `go test -run='^$' -bench=. -count=10` | `benchstat old.txt new.txt` (`~` = не значимо) |
| PHP | phpbench (`--report=aggregate`) | rstdev > 2% — замер шумный; база через `--tag` / `--ref` |
| JS / TS | tinybench, mitata | вручную по сэмплам; для CLI — hyperfine |
| Python | pyperf, pytest-benchmark | `pyperf compare_to ref.json new.json --table` (t-тест); `pytest --benchmark-compare` |
| JVM | JMH | ± ошибка в отчёте JMH на двух ревизиях |
| .NET | BenchmarkDotNet (Release, `[MemoryDiagnoser]`) | колонка Ratio с `Baseline = true` |
| Rust | criterion | `cargo bench -- --save-baseline before`, затем `--baseline before` |
| C / C++ | Google Benchmark | `compare.py benchmarks old new` (U-тест, ≥9 повторов) |
| Ruby | benchmark-ips | `x.compare!` («same-ish» = в пределах ошибки) |
| Любая CLI-команда | `hyperfine -w 3 -r 20 'cmd_old' 'cmd_new'` | встроенное сравнение с первой командой |

## Профиль — до гипотез, не вместо замера
Профиль показывает, **где** тратится время. Выигрыш доказывает только замер. Как читать flame graph: ширина прямоугольника — доля сэмплов, ось X **не время**, верхний край — что было на CPU (https://www.brendangregg.com/flamegraphs.html).

Источники: https://pkg.go.dev/golang.org/x/perf/cmd/benchstat, https://pyperf.readthedocs.io/en/latest/cli.html, https://github.com/sharkdp/hyperfine, https://github.com/openjdk/jmh, https://benchmarkdotnet.org/articles/overview.html, https://bheisler.github.io/criterion.rs/book/user_guide/command_line_options.html, https://github.com/google/benchmark/blob/main/docs/tools.md, https://github.com/evanwashere/mitata.

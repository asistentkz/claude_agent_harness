# Другие языки — короткие карточки

Полных справочников пока нет: правки только A, B — находки, если в проекте нет бенчмарка. Детали — по официальной документации языка (WebFetch).

## Java / Kotlin (JVM)
- **Профиль:** async-profiler (`asprof -d 30 -f flame.html <PID>`, без safepoint bias), JFR (`-XX:StartFlightRecording=filename=app.jfr,settings=profile` или `jcmd <pid> JFR.start`) → JDK Mission Control.
- **Замер:** только JMH (`java -jar target/benchmarks.jar`); ручной цикл с `System.nanoTime` недостоверен. Результат возвращать или отдавать в `Blackhole`, иначе JIT выбросит вычисление.
- **Антипаттерны:** autoboxing в горячем цикле (`List<Integer>`) → примитивы или примитивные коллекции — B; `String +=` в цикле → `StringBuilder` — B; N+1 в JPA/Hibernate → `JOIN FETCH` / `@EntityGraph` — зона `ah-db-optimizer` (с пагинацией — C: Hibernate пагинирует в памяти, HHH000104); Kotlin `Sequence` против коллекций на длинных цепочках — B.
- Источники: https://github.com/openjdk/jmh, https://github.com/async-profiler/async-profiler, https://docs.oracle.com/javase/tutorial/java/data/autoboxing.html.

## C# / .NET
- **Профиль:** `dotnet-counters monitor` (первичная картина: GC, аллокации, thread pool) → `dotnet-trace collect --process-id <PID>` (`--format Speedscope`). Профиль `cpu-sampling` из `collect` убран.
- **Замер:** BenchmarkDotNet, только Release; `[MemoryDiagnoser]`, `[Benchmark(Baseline = true)]` → колонка Ratio.
- **Антипаттерны:** LINQ в горячем пути → цикл — B; boxing value-типов → дженерики — B; `async void` вне обработчиков событий → `Task` — C (вызывающий без `await` начнёт молча терять исключение, раньше процесс падал); `.Result` / `.Wait()` → `await` — C (перестаёт срабатывать `catch (AggregateException)`, возможны дедлоки при смешении); лишние `Task` на синхронном пути → `ValueTask` — B; копирование подстрок и буферов → `Span<T>` / `Memory<T>` — B; N+1 в EF Core → `Include` — зона `ah-db-optimizer`.
- Источники: https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-trace, https://learn.microsoft.com/en-us/dotnet/core/diagnostics/dotnet-counters, https://benchmarkdotnet.org/articles/overview.html, https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios.

## Rust
- **Профиль:** `cargo flamegraph`, `samply`, `perf`; DHAT для аллокаций. В release для профиля — `debug = "line-tables-only"`.
- **Замер:** criterion — `cargo bench -- --save-baseline before`, затем `cargo bench -- --baseline before`. Замеры только `--release`.
- **Антипаттерны:** лишние `clone()` / `to_owned()` → ссылки, `Cow` — B (компилятор проверит владение, выигрыш нужно замерить); `Vec` / `HashMap` без `with_capacity` — B; `format!` на горячем пути — B; построчное чтение `lines()` → `read_line` в переиспользуемую строку — B; настройки `[profile.release]` (`lto`, `codegen-units`) — сборка, только находка.
- Источники: https://nnethercote.github.io/perf-book/, https://bheisler.github.io/criterion.rs/book/user_guide/command_line_options.html.

## Ruby
- **Профиль:** stackprof (`StackProf.run(mode: :cpu, out: ...)`, `--flamegraph`). **Замер:** benchmark-ips (`x.compare!`; «same-ish» = в пределах ошибки).
- **Антипаттерны:** N+1 в ActiveRecord → `includes` / `preload` — зона `ah-db-optimizer`; `each` + `<<` вместо `map` — B.
- Источники: https://github.com/tmm1/stackprof, https://github.com/evanphx/benchmark-ips.

## C / C++
- **Профиль:** `perf record -g` / `perf report`, Valgrind Callgrind. **Замер:** Google Benchmark, сравнение `compare.py benchmarks old new` (U-тест, ≥9 повторов).
- **Антипаттерны:** копирование больших объектов по значению → `const&` / move — C (меняется время жизни и алиасинг); аллокации в цикле → `reserve` — B; флаги компилятора (`-O3`, LTO) — сборка, только находка.
- Источник: https://github.com/google/benchmark/blob/main/docs/tools.md.

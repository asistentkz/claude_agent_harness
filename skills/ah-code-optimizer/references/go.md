# Go

## Профиль
- pprof: профили cpu, heap, goroutine, block, mutex. block и mutex выключены по умолчанию — `runtime.SetBlockProfileRate`, `runtime.SetMutexProfileFraction`.
- Через тесты: `go test -run='^$' -bench=BenchmarkX -cpuprofile cpu.out -memprofile mem.out`, затем `go tool pprof -http=: cpu.out`.
- Execution tracer (`go tool trace`) — для задержек и планировщика, не для поиска горячих функций.
- На проде профилировать можно (сэмплирующий профайлер), но порт `net/http/pprof` наружу не открывать, и в рамках этого скилла к живому серверу не подключаться.

## Замер
- `for b.Loop() { ... }` (Go 1.24+) вместо `for i := 0; i < b.N; i++`; `b.ReportAllocs()` или `-benchmem` для аллокаций.
- `go test -run='^$' -bench=. -count=10 > old.txt` → правка → то же в `new.txt` → `benchstat old.txt new.txt`. `~` в выводе — различие не значимо.

## Антипаттерны

| Признак | Правка | Класс |
|---|---|---|
| `runtime.mallocgc` заметно в профиле, аллокации в горячем цикле | переиспользовать буферы, `sync.Pool` для короткоживущих объектов; escape-анализ `go build -gcflags=-m` | B |
| `s += x` в цикле | `strings.Builder` + `Grow(n)` | B |
| `append` в цикле при известном размере | `make([]T, 0, n)` | B |
| Горутина на каждый элемент без лимита | ограниченный пул воркеров / `errgroup.SetLimit` | C |
| Горутины не завершаются (рост в профиле goroutine) | отмена через `context`, закрытие каналов | находка с готовой правкой |
| Конкуренция за мьютекс (mutex-профиль) | сузить критическую секцию, шардирование | C |
| `defer` внутри длинного цикла (откладывается до выхода из функции, копятся открытые ресурсы) | вынести тело итерации в функцию | C — меняется момент закрытия ресурсов и порядок ошибок |
| Новый `http.Client` / `sql.DB` на вызов | общий экземпляр | C — у прежних клиентов могли быть свои таймауты и транспорт |
| `regexp.MustCompile` с постоянным шаблоном внутри функции | переменная пакета | A (`*regexp.Regexp` безопасен для конкурентного использования) |
| `GOGC` / `GOMEMLIMIT` | настройка рантайма — инфраструктура | только находка |

Источники: https://go.dev/doc/diagnostics, https://pkg.go.dev/testing, https://pkg.go.dev/golang.org/x/perf/cmd/benchstat, https://go.dev/doc/gc-guide, https://pkg.go.dev/strings#Builder.

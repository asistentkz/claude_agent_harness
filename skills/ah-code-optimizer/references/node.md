# JavaScript / TypeScript (Node.js, браузер)

## Профиль
- V8 tick-профайлер: `node --prof app.js` → `node --prof-process isolate-*.log > processed.txt`; смотреть `[Bottom up (heavy) profile]`.
- Flame graph: `npx 0x app.js` или `perf record -g -- node --perf-basic-prof app.js`.
- `node --inspect` + Chrome DevTools → Performance / Memory. Браузер: DevTools → Performance, Lighthouse.
- К живому процессу на сервере в рамках скилла не подключаться.

## Замер
- tinybench, mitata (результат оборачивать в `do_not_optimize`, иначе JIT выбросит работу). Для CLI-скриптов — hyperfine.

## Антипаттерны

| Признак | Правка | Класс |
|---|---|---|
| `fs.readFileSync`, `crypto.pbkdf2Sync`, `zlib.*Sync` в обработчике запроса | async-аналог | C — на `await` появляется гонка между запросами |
| `execSync` | `spawn` / `execFile` | C — не аналог: нет оболочки, нет исключения при ненулевом коде |
| Долгий синхронный CPU-код блокирует event loop | порезать через `setImmediate`, вынести в worker | C |
| Регулярка с вложенными квантификаторами `(a+)*` на пользовательском вводе (ReDoS) | переписать без вложенности, ограничить длину ввода | C — легко изменить, что совпадает |
| `JSON.parse` / `stringify` больших объектов на горячем пути | лимит размера, потоковый парсер | C |
| `await` в цикле по независимым элементам | `Promise.all` | C — rate-limit внешних API, пул соединений БД |
| `array.includes(x)` внутри цикла | `Set`, построенный один раз | A — `includes` и `Set.has` сравнивают одинаково (SameValueZero); убедиться, что аргумент всегда массив, а не строка |
| `array.find(p)` внутри цикла | `Map` по ключу, построенный один раз | A, если ключи уникальны и предикат — строгое равенство по ключу. Иначе C: `Map` при дублях хранит последнее, `find` возвращал первое; нестрогое `==` станет строгим |
| `new RegExp(...)` с постоянным шаблоном на каждый вызов | константа модуля | A без флагов `g` / `y`; с ними — C (общее состояние `lastIndex`) |
| Пересоздание клиента (axios instance, клиент БД) на вызов | общий экземпляр | C |
| Слушатели и таймеры без снятия (утечка) | `removeListener`, `clearInterval`, `AbortController` | находка с готовой правкой |
| Фронтенд: лишние ре-рендеры, тяжёлые зависимости в бандле | мемоизация компонентов, ленивая загрузка | B / C |

Источники: https://nodejs.org/en/learn/getting-started/profiling, https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop, https://nodejs.org/en/learn/diagnostics/flame-graphs, https://github.com/tinylibs/tinybench, https://github.com/evanwashere/mitata.

# Сборка из корня проекта: docker build -f backend/Dockerfile -t <id> .
#
# Компилятор — последний выпуск Go 1.26: в патч-версиях исправления безопасности
# стандартной библиотеки. Уровень языка задаёт строка `go` в go.mod.

FROM golang:1.26-alpine AS build
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
# Только исходники: .env и secrets/ не должны попасть даже в слой сборки.
# Новая папка с кодом в backend/ — добавь её сюда же.
COPY backend/cmd ./cmd
COPY backend/internal ./internal
COPY backend/migrations ./migrations
COPY backend/web ./web
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/server ./cmd/server

FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
COPY --from=build /out/server /app/server
# Шаблоны, статика и миграции встроены в бинарник: рядом ничего не нужно.
#
# Настройки — в файле окружения на хосте, не в образе: APP_ENV=prod, PUBLIC_URL,
# DATABASE_URL (или NO_DATABASE=true), SESSION_SECRET. Имена — в .env.example.
#
# Адреса в образе — только loopback: забытый флаг даёт «сервис недоступен», а не порт,
# открытый в интернет мимо обратного прокси.
#
# База на этом же хосте: сеть хоста, адреса образа подходят как есть:
#   docker run --stop-timeout 30 --network host --env-file /etc/<id>/env <id>
# TRUSTED_PROXIES по умолчанию тогда подходит: прокси приходит с 127.0.0.1.
#
# База на другом хосте: сеть моста. Внутри контейнера слушаем все интерфейсы, а на хосте
# порты публикуются только на loopback (одной строкой):
#   docker run --stop-timeout 30 -e LISTEN_ADDR=:8080 -e INTERNAL_ADDR=:9090
#     -p 127.0.0.1:8080:8080 -p 127.0.0.1:9090:9090 --env-file /etc/<id>/env <id>
# Прокси на хосте приходит в контейнер с адреса моста Docker: добавь его сеть в
# TRUSTED_PROXIES (её показывает docker network inspect bridge), иначе все клиенты
# окажутся одним адресом.
#
# Миграции — отдельным шагом выкладки, до запуска новой версии:
#   docker run --rm --network host --env-file /etc/<id>/env <id> migrate up
# Первый админ: ссылка пишется в /secrets/first-admin.txt внутри контейнера, поэтому
# смонтируй каталог хоста, доступный пользователю 65532:
#   docker run --rm --network host --env-file /etc/<id>/env -v /etc/<id>/secrets:/secrets <id> admin first --login <логин>
ENV LISTEN_ADDR=127.0.0.1:8080 INTERNAL_ADDR=127.0.0.1:9090
EXPOSE 8080 9090
# SIGTERM: сервер до 20 с дожидается запросов в работе. Docker по умолчанию ждёт 10 с,
# поэтому --stop-timeout 30 (или stop_grace_period: 30s в compose) обязателен.
STOPSIGNAL SIGTERM
USER nonroot
ENTRYPOINT ["/app/server"]
CMD ["serve"]

# Сборка из корня проекта: docker build -f backend/Dockerfile -t <id> .
#
# Python — последний выпуск 3.14: в патч-версиях исправления безопасности. uv закреплён
# по digest образа: тот же uv, что в uv.lock-проверках, без подмены тега.

FROM ghcr.io/astral-sh/uv:0.13.14@sha256:c27ad011934a5ce853963fef628d402706dac38f6621bf9ccdae416e8fb225e8 AS uv

# python:3.14-slim закреплён по digest индекса образа (тег 3.14-slim, 2026-12-09): тег переставляется, digest — нет.
# Обновление: digest нового 3.14-slim из реестра (hub.docker.com/v2/repositories/library/python/tags/3.14-slim).
FROM python:3.14-slim@sha256:38252129834048ebaf378a26f982717f92dc6328708291e8638eb3d9c5940e58 AS build
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never UV_PROJECT_ENVIRONMENT=/app/.venv
WORKDIR /app
# Сначала только зависимости: слой кешируется, пока не меняется uv.lock. --locked — ровно
# версии из uv.lock, без dev-зависимостей (линтеры и тесты в образ не идут).
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --locked --no-dev --no-install-project
# Только исходники: .env и secrets/ не должны попасть даже в слой сборки.
# Новая папка с кодом в backend/ — добавь её сюда же.
COPY backend/alembic.ini ./
COPY backend/app ./app
COPY backend/migrations ./migrations
COPY backend/web ./web

# тот же образ, что у сборки: python:3.14-slim
FROM python:3.14-slim@sha256:38252129834048ebaf378a26f982717f92dc6328708291e8638eb3d9c5940e58
# Не root: взломанный процесс не получает прав на систему контейнера.
RUN groupadd --system --gid 10001 app && useradd --system --uid 10001 --gid app --no-create-home app
WORKDIR /app
COPY --from=build /app /app
# Настройки — в файле окружения на хосте, не в образе: APP_ENV=prod, PUBLIC_URL,
# DATABASE_URL (или NO_DATABASE=true), SESSION_SECRET. Имена — в .env.example.
#
# Адреса в образе — только loopback: забытый флаг даёт «сервис недоступен», а не порт,
# открытый в интернет мимо обратного прокси.
#
# База на этом же хосте: сеть хоста, адреса образа подходят как есть:
#   docker run --stop-timeout 30 --network host --env-file /etc/<id>/env <id>
#
# База на другом хосте: сеть моста. Внутри контейнера слушаем все интерфейсы, а на хосте
# порты публикуются только на loopback (одной строкой):
#   docker run --stop-timeout 30 -e LISTEN_ADDR=:8080 -e INTERNAL_ADDR=:9090
#     -p 127.0.0.1:8080:8080 -p 127.0.0.1:9090:9090 --env-file /etc/<id>/env <id>
# Прокси на хосте приходит в контейнер с адреса моста Docker: добавь его сеть в
# TRUSTED_PROXIES (её показывает docker network inspect bridge).
#
# Миграции — отдельным шагом выкладки, до запуска новой версии:
#   docker run --rm --network host --env-file /etc/<id>/env <id> migrate up
# Первый админ: ссылка пишется в /secrets/first-admin.txt внутри контейнера, поэтому
# смонтируй каталог хоста, доступный пользователю 10001:
#   docker run --rm --network host --env-file /etc/<id>/env -v /etc/<id>/secrets:/secrets <id> admin first --login <логин>
ENV PATH="/app/.venv/bin:$PATH" PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    LISTEN_ADDR=127.0.0.1:8080 INTERNAL_ADDR=127.0.0.1:9090
EXPOSE 8080 9090
# SIGTERM: сервер до 20 с дожидается запросов в работе. Docker по умолчанию ждёт 10 с,
# поэтому --stop-timeout 30 (или stop_grace_period: 30s в compose) обязателен.
STOPSIGNAL SIGTERM
USER 10001
ENTRYPOINT ["python", "-m", "app"]
CMD ["serve"]

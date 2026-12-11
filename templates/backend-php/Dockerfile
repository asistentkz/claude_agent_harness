# Сборка из корня проекта: docker build -f backend/Dockerfile -t <id> .
#
# Зависимости ставит этап vendor тем же composer.phar, что шаг deps на машине разработчика:
# версия 2.11.4 закреплена по sha256 (ADD --checksum, BuildKit), образ PHP — по digest.
# Образа composer:2.11.4 на Docker Hub нет, поэтому composer берётся файлом, а не образом.
# В итоговый образ идут только vendor/ без dev-пакетов и исходники; процесс работает от www-data.
# Локальные vendor/, .tools/, storage/, bootstrap/cache/*.php и .env в сборку не попадают
# (.dockerignore проекта).

FROM php:8.5-apache@sha256:256c25149bca6639f538ece3c5dda90684409227dec546b87ca174950569b8f1 AS base
# Тело запроса — не больше 64 КиБ, как у Go (post_max_size здесь и LimitRequestBody в Apache ниже).
# Продукт принимает файлы — подними оба предела вместе.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libpq-dev libicu-dev libzip-dev \
 && docker-php-ext-install -j"$(nproc)" pdo_pgsql pgsql intl zip \
 && rm -rf /var/lib/apt/lists/* \
 && cp "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini" \
 && printf 'expose_php = Off\nzend.exception_ignore_args = On\npost_max_size = 64K\nupload_max_filesize = 64K\n' > "$PHP_INI_DIR/conf.d/zz-product.ini" \
 && php -r 'exit(defined("PASSWORD_ARGON2ID") ? 0 : 1);'

FROM base AS vendor
# сборка идёт от root внутри временного этапа — composer об этом не предупреждает
ENV COMPOSER_ALLOW_SUPERUSER=1
ADD --checksum=sha256:564e8ef1c09f08d3e3244b652e61379ee5153a8ea014debce0490ac9f81ec8de https://getcomposer.org/download/2.11.4/composer.phar /usr/local/lib/composer.phar
WORKDIR /app
COPY backend/composer.json backend/composer.lock ./
# расширения сверяются с теми, что стоят в итоговом образе (этап base)
RUN php /usr/local/lib/composer.phar install --no-dev --no-interaction --no-progress --prefer-dist --no-autoloader --no-scripts
# Только исходники: .env и secrets/ не должны попасть даже в слой сборки.
# Новая папка с кодом в backend/ — добавь её сюда и в этап ниже.
COPY backend/app ./app
COPY backend/database ./database
RUN php /usr/local/lib/composer.phar dump-autoload --no-dev --optimize --classmap-authoritative --no-scripts

FROM base
# Apache слушает LISTEN_ADDR — по умолчанию только loopback, как у Go: забытый флаг даёт «сервис
# недоступен», а не порт, открытый в интернет мимо обратного прокси. Порт выше 1024 — без root.
# Каждая проверка пароля (argon2id) берёт 64 МиБ: процессов не больше 16 — до 1 ГиБ на хеши
# под нагрузкой, лишние запросы ждут в очереди. Это же шлюз параллельных хешей.
COPY <<'EOF' /etc/apache2/conf-available/zz-product.conf
ServerTokens Prod
ServerSignature Off
TraceEnable Off
<IfModule mpm_prefork_module>
    MaxRequestWorkers 16
</IfModule>
EOF
# Документы — public/, всё прочее — через index.php.
COPY <<'EOF' /etc/apache2/sites-available/000-default.conf
<VirtualHost *:*>
    DocumentRoot /var/www/html/public
    LimitRequestBody 65536
    Header onsuccess unset X-Content-Type-Options
    Header always set X-Content-Type-Options nosniff
    <Directory /var/www/html/public>
        Options -Indexes
        AllowOverride None
        Require all granted
        FallbackResource /index.php
    </Directory>
    # статика — только файлы: PHP здесь не исполняется, заголовки — как у страниц
    <Directory /var/www/html/public/static>
        <IfModule php_module>
            php_admin_flag engine off
        </IfModule>
        Header set X-Frame-Options DENY
        Header set Referrer-Policy no-referrer
        Header set Content-Security-Policy "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    </Directory>
    # /internal/* (готовность, метрики) — только с этой машины (и LoopbackOnly в коде);
    # снаружи 404, как несуществующий адрес
    RewriteEngine On
    RewriteCond expr "! -R '127.0.0.0/8' && ! -R '::1/128'"
    RewriteRule ^/internal(/|$) - [R=404,L]
    # токен приглашения в пути не пишется в журнал: для /invite/ — строка без пути
    SetEnvIf Request_URI "^/invite/" tokenurl
    LogFormat "%h %l %u %t \"%r\" %>s %O \"%{User-Agent}i\"" ah_access
    LogFormat "%h %l %u %t \"%m /invite/<token> %H\" %>s %O \"%{User-Agent}i\"" ah_token
    CustomLog ${APACHE_LOG_DIR}/access.log ah_access env=!tokenurl
    CustomLog ${APACHE_LOG_DIR}/access.log ah_token env=tokenurl
</VirtualHost>
EOF
RUN a2enmod headers rewrite \
 && a2disconf other-vhosts-access-log \
 && a2enconf zz-product \
 && sed -ri 's/^Listen 80$/Listen ${LISTEN_ADDR}/' /etc/apache2/ports.conf \
 && grep -q '^Listen ${LISTEN_ADDR}$' /etc/apache2/ports.conf

WORKDIR /var/www/html
COPY --from=vendor /app/vendor ./vendor
COPY backend/artisan backend/server.php backend/composer.json ./
COPY backend/app ./app
COPY backend/bootstrap ./bootstrap
COPY backend/config ./config
COPY backend/database ./database
COPY backend/public ./public
COPY backend/resources ./resources
COPY backend/routes ./routes
# storage/ — пустые каталоги, не копия с машины разработчика (там журналы, кеш, сессии).
# lang/ — переводы lang/<язык>.json; появились — замени mkdir на COPY backend/lang ./lang.
RUN mkdir -p storage/app storage/framework/cache/data storage/framework/sessions storage/framework/testing \
    storage/framework/views storage/logs bootstrap/cache lang \
 && APP_ENV=prod NO_DATABASE=true php artisan package:discover \
 && chown -R www-data:www-data storage bootstrap/cache /var/run/apache2 /var/lock/apache2 /var/log/apache2

# Настройки — в файле окружения на хосте, не в образе: APP_ENV=prod, PUBLIC_URL, DATABASE_URL
# (или NO_DATABASE=true), APP_KEY. Имена — в .env.example. Без них сервис отвечает 503 и пишет
# причину в журнал.
#
# Сеть хоста: адрес образа 127.0.0.1:8080 подходит как есть, обратный прокси на хосте приходит
# с 127.0.0.1 — TRUSTED_PROXIES по умолчанию верен, база на этом же хосте видна как localhost:
#   docker run --stop-timeout 30 --network host --env-file /etc/<id>/env <id>
# Другой адрес или порт — LISTEN_ADDR в формате Apache: адрес:порт (127.0.0.1:8081), не «:8081».
# Сеть моста не нужна. Если всё же она: LISTEN_ADDR=0.0.0.0:8080, -p 127.0.0.1:8080:8080, а в
# TRUSTED_PROXIES — только адрес шлюза моста с /32 (Gateway в docker network inspect bridge),
# не вся сеть: иначе любой контейнер подделает адрес клиента.
#
# Миграции — отдельным шагом выкладки, до запуска новой версии:
#   docker run --rm --network host --env-file /etc/<id>/env <id> php artisan migrate --force
# Планировщик (чистка таблиц входа) — отдельный контейнер того же образа:
#   docker run -d --network host --env-file /etc/<id>/env <id> php artisan schedule:work
# Первый админ: ссылка пишется в /var/www/secrets/first-admin.txt внутри контейнера, поэтому
# смонтируй каталог хоста, доступный пользователю www-data (uid 33):
#   docker run --rm --network host --env-file /etc/<id>/env -v /etc/<id>/secrets:/var/www/secrets <id> php artisan admin:first --login=<логин>
ENV LISTEN_ADDR=127.0.0.1:8080
EXPOSE 8080
USER www-data
CMD ["apache2-foreground"]

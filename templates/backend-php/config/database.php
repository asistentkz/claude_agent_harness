<?php

// Одна строка подключения libpq для всех стеков: DATABASE_URL=postgres://…?sslmode=disable.
// Laravel разбирает её сам (схема postgres → pgsql, sslmode из запроса). Пароль — только в .env.

return [
    'default' => 'pgsql',
    'connections' => [
        'pgsql' => [
            'driver' => 'pgsql',
            'url' => env('DATABASE_URL'),
            'charset' => 'utf8',
            'prefix' => '',
            'prefix_indexes' => true,
            'search_path' => 'public',
            'sslmode' => 'prefer',
            // время без пояса в запросах — UTC, как и у приложения
            'timezone' => 'UTC',
            // недоступная база — быстрый отказ (готовность 503), а не минута ожидания
            'options' => [PDO::ATTR_TIMEOUT => 5],
        ],
    ],
    'migrations' => ['table' => 'migrations', 'update_date_on_publish' => true],
    'redis' => [],
];

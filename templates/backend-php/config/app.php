<?php

// Значения готовит bootstrap/env.php (App\Support\Boot): APP_ENV здесь уже в именах Laravel,
// исходное dev/test/prod — в APP_STAGE.

return [
    'name' => env('APP_NAME', 'product'),
    'env' => env('APP_ENV', 'production'),
    'stage' => env('APP_STAGE', 'prod'),
    'no_database' => env('NO_DATABASE', false),
    // подробности сбоя клиенту не показываются никогда: причина — в журнале по request_id
    'debug' => false,
    'url' => env('APP_URL', 'http://localhost:8080'),
    'timezone' => 'UTC',
    'locale' => 'ru',
    'fallback_locale' => 'ru',
    'faker_locale' => 'ru_RU',
    'cipher' => 'AES-256-CBC',
    'key' => env('APP_KEY'),
    'previous_keys' => [],
    'maintenance' => ['driver' => 'file'],
];

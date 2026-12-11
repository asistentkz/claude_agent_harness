<?php

// Сессии в базе (таблица sessions). В cookie — только случайный номер сессии; с Secure — имя
// __Host-sid: браузер не примет её по http и с Domain, соседний поддомен сессию не подсунет.
// Простой — 24 часа (lifetime); абсолютный срок входа 14 суток — AbsoluteSessionLifetime.

$secure = filter_var(env('SESSION_SECURE_COOKIE', true), FILTER_VALIDATE_BOOLEAN);

return [
    'driver' => 'database',
    'lifetime' => 24 * 60,
    'expire_on_close' => false,
    'encrypt' => false,
    // JSON, а не serialize(): строка из таблицы sessions не превращается в объекты PHP
    'serialization' => 'json',
    'files' => storage_path('framework/sessions'),
    'connection' => null,
    'table' => 'sessions',
    'store' => null,
    'lottery' => [2, 100],
    'cookie' => $secure ? '__Host-sid' : 'sid',
    'path' => '/',
    'domain' => null,
    'secure' => $secure,
    'http_only' => true,
    'same_site' => 'lax',
    'partitioned' => false,
];

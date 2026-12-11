<?php

// Маршрутизатор встроенного сервера PHP вместо artisan serve:
//   php -S 127.0.0.1:8080 -t public server.php
// Готовые файлы отдаются только из public/static/ и с теми же заголовками безопасности, что у Go;
// .htaccess, index.php и всё вне public/static — через приложение (там 404). Для разработки и
// проверок; на сервере — Apache из Dockerfile.

// причина сбоя — в журнал, не в ответ (php.ini-development показывает ошибки клиенту)
ini_set('display_errors', '0');
header_remove('X-Powered-By');

$path = rawurldecode((string) parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH));

// \0 в пути: realpath() бросил бы исключение — отказ сразу
if (str_contains($path, "\0")) {
    http_response_code(400);
    header('Content-Type: application/json; charset=utf-8');
    header('X-Content-Type-Options: nosniff');
    header('X-Request-Id: '.($id = bin2hex(random_bytes(8))));
    echo json_encode(['error' => 'bad_request', 'request_id' => $id]);

    return true;
}

$static = realpath(__DIR__.'/public/static');
$file = realpath(__DIR__.'/public'.$path);

if ($static !== false && $file !== false && is_file($file) && str_starts_with($file, $static.DIRECTORY_SEPARATOR)) {
    $types = [
        'css' => 'text/css; charset=utf-8', 'js' => 'text/javascript; charset=utf-8', 'json' => 'application/json',
        'svg' => 'image/svg+xml', 'png' => 'image/png', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'gif' => 'image/gif',
        'webp' => 'image/webp', 'ico' => 'image/x-icon', 'woff2' => 'font/woff2', 'woff' => 'font/woff', 'txt' => 'text/plain; charset=utf-8',
    ];
    header('Content-Type: '.($types[strtolower(pathinfo($file, PATHINFO_EXTENSION))] ?? 'application/octet-stream'));
    header('Content-Length: '.filesize($file));
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: no-referrer');
    header("Content-Security-Policy: default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    header('X-Request-Id: '.bin2hex(random_bytes(8)));
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'HEAD') {
        readfile($file);
    }

    return true;
}

require __DIR__.'/public/index.php';

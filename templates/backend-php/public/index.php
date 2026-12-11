<?php

// Вход веб-запросов (Apache в образе и server.php у php -S). Окружение — bootstrap/env.php:
// без APP_ENV или базы сервис отвечает 503 и пишет причину в журнал, а не работает «как в тесте».

use Illuminate\Foundation\Application;
use Illuminate\Http\Request;

define('LARAVEL_START', microtime(true));

// версия PHP в заголовке — подсказка для подбора эксплойта
header_remove('X-Powered-By');

require __DIR__.'/../vendor/autoload.php';
require __DIR__.'/../bootstrap/env.php';

/** @var Application $app */
$app = require_once __DIR__.'/../bootstrap/app.php';

$app->handleRequest(Request::capture());

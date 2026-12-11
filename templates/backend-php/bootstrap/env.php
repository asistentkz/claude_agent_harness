<?php

// Окружение до старта Laravel: backend/.env и ../.env (корневой пишет init-env) дополняют то,
// чего нет в окружении процесса; затем строгий конфиг (App\Support\Settings). Ошибка настроек:
// в консоли — код выхода 2, в вебе — 503. Laravel сам .env не читает (bootstrap/app.php).

use App\Support\Boot;

Boot::environment(dirname(__DIR__), PHP_SAPI === 'cli');

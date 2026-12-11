<?php

// Сборка приложения: маршруты, middleware и единый формат ошибок. Окружение к этому моменту уже
// собрано и проверено (bootstrap/env.php), поэтому Laravel сам .env не читает.

use App\Http\Middleware\AbsoluteSessionLifetime;
use App\Http\Middleware\BeforeSession;
use App\Http\Middleware\RequestId;
use App\Http\Middleware\SecurityHeaders;
use App\Support\Boot;
use App\Support\Faults;
use App\Support\Respond;
use Illuminate\Contracts\Auth\Middleware\AuthenticatesRequests;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Request;

// PHPStan (Larastan) собирает приложение в каждом параллельном процессе: на Windows их одновременная
// запись bootstrap/cache/{packages,services}.php роняет анализ. У анализа — свои файлы на процесс.
if (defined('__PHPSTAN_RUNNING__')) {
    foreach (['APP_PACKAGES_CACHE' => 'packages', 'APP_SERVICES_CACHE' => 'services'] as $key => $name) {
        // путь от корня приложения: путь Windows с буквой диска Laravel счёл бы относительным
        $file = 'storage/framework/cache/phpstan-'.getmypid().'-'.$name.'.php';
        putenv($key.'='.$file);
        $_ENV[$key] = $_SERVER[$key] = $file;
        register_shutdown_function(static fn () => @unlink(dirname(__DIR__).'/'.$file));
    }
}

$app = Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        using: function (): void {
            require __DIR__.'/../routes/web.php';
        },
        commands: __DIR__.'/../routes/console.php',
    )
    ->withMiddleware(function (Middleware $middleware): void {
        // номер запроса и заголовки безопасности — на каждом ответе, включая ошибки и 404
        $middleware->prepend([RequestId::class, SecurityHeaders::class]);
        // X-Forwarded-For принимается только от своих прокси (TRUSTED_PROXIES, по умолчанию loopback)
        $middleware->trustProxies(at: Boot::trustedProxies());
        // после TrustProxies (адрес клиента уже известен) и до сессии: лимит гостей и предел тела формы
        $middleware->append(BeforeSession::class);
        // группу web (сессия, CSRF) маршруты берут явно: /healthz и /internal/* живут без сессии
        $middleware->redirectGuestsTo('/login');
        // истёкший вход закрывается до auth, но после StartSession
        $middleware->prependToPriorityList(before: AuthenticatesRequests::class, prepend: AbsoluteSessionLifetime::class);
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        // сбой — в журнал без секретов и в счётчик; стандартная запись Laravel не нужна
        $exceptions->report(fn (Throwable $e) => Faults::report($e))->stop();
        $exceptions->render(fn (Throwable $e, Request $request) => Respond::exception($e, $request));
    })->create();

$app->loadEnvironmentFrom('.env.not-read-by-laravel');

return $app;

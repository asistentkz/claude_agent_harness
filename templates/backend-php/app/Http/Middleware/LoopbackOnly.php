<?php

namespace App\Http\Middleware;

use App\Support\Net;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * /internal/* (готовность и метрики) — только с этой же машины и мимо прокси: отдельного служебного
 * порта у php -S и Apache нет. Запрос через прокси (есть заголовки пересылки) получает 404, как
 * несуществующий адрес: снаружи служебное не видно и не нагружает базу.
 */
final class LoopbackOnly
{
    public const FORWARDING = ['X-Forwarded-For', 'X-Forwarded-Host', 'X-Forwarded-Proto', 'X-Real-Ip', 'Forwarded', 'Client-Ip'];

    public function handle(Request $request, Closure $next): Response
    {
        $peer = $request->server('REMOTE_ADDR');
        if (! Net::isLoopbackIp(is_string($peer) ? $peer : null)) {
            abort(404);
        }
        foreach (self::FORWARDING as $name) {
            if ($request->headers->has($name)) {
                abort(404);
            }
        }

        /** @var Response */
        return $next($request);
    }
}

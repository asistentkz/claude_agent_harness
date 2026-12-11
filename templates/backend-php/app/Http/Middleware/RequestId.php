<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Symfony\Component\HttpFoundation\Response;

/**
 * Номер запроса для журнала и тела ошибки. Входящий X-Request-Id не принимается: клиент подмешал бы
 * свои запросы в чужой след в журнале.
 */
final class RequestId
{
    public function handle(Request $request, Closure $next): Response
    {
        $id = bin2hex(random_bytes(8));
        $request->attributes->set('request_id', $id);
        Log::shareContext(['request_id' => $id]);

        /** @var Response $response */
        $response = $next($request);
        $response->headers->set('X-Request-Id', $id);

        return $response;
    }
}

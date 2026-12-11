<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Страницы с сессией, CSRF-токеном или токеном в пути: не кешировать, не отдавать адрес в Referer.
 * Предел тела формы (413) — раньше, в BeforeSession: до того, как откроется сессия.
 */
final class PrivatePages
{
    public function handle(Request $request, Closure $next): Response
    {
        /** @var Response $response */
        $response = $next($request);
        $response->headers->set('Cache-Control', 'no-store');
        $response->headers->set('Referrer-Policy', 'no-referrer');

        return $response;
    }
}

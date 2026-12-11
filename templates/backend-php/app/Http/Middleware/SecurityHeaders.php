<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Без угадывания типа, без встраивания в чужие страницы, без Referer (в ссылках-приглашениях токен)
 * и CSP только со своими скриптами и стилями — как у каркаса Go. По https добавляется HSTS.
 */
final class SecurityHeaders
{
    public const CSP = "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

    public function handle(Request $request, Closure $next): Response
    {
        /** @var Response $response */
        $response = $next($request);
        $h = $response->headers;
        $h->set('X-Content-Type-Options', 'nosniff');
        $h->set('Referrer-Policy', 'no-referrer');
        $h->set('X-Frame-Options', 'DENY');
        $h->set('Content-Security-Policy', self::CSP);
        if (config('session.secure') === true) {
            $h->set('Strict-Transport-Security', 'max-age=31536000');
        }

        return $response;
    }
}

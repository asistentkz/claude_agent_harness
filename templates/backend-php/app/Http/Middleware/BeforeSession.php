<?php

namespace App\Http\Middleware;

use App\Support\Boot;
use App\Support\Net;
use App\Support\Respond;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\RateLimiter;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

/**
 * Глобально, после TrustProxies и до сессии (группа web открывает её позже):
 * - запрос без своей сессии пишет строку в sessions, поэтому гостевые запросы (GET /login,
 *   /invite/*, любой POST) ограничены по адресу клиента, IPv6 — по сети /64;
 * - тело формы входа или приглашения больше 16 КиБ — 413 до сессии (общий предел тела — у Apache
 *   и post_max_size образа);
 * - X-Forwarded-For от частного адреса вне TRUSTED_PROXIES — раз в сутки предупреждение в журнал:
 *   прокси, скорее всего, не записан в доверенные, и все клиенты видны одним адресом.
 */
final class BeforeSession
{
    public const MAX_FORM_BODY = 16 * 1024;

    // место для офиса за одним адресом; перебор пароля ограничивают ещё auth-forms и блок пары
    public const GUEST_PER_MINUTE = 120;

    private const HINT_KEY = 'hint:untrusted-proxy';

    public function handle(Request $request, Closure $next): Response
    {
        $this->proxyHint($request);

        if ($request->is('login', 'logout', 'invite/*') && (int) $request->header('Content-Length', '0') > self::MAX_FORM_BODY) {
            return Respond::error($request, 413);
        }

        if (self::isGuestPage($request)) {
            $key = 'guest:'.Net::attemptKey((string) $request->ip());
            if (RateLimiter::tooManyAttempts($key, self::GUEST_PER_MINUTE)) {
                return Respond::error($request, 429, '', ['Retry-After' => (string) max(1, RateLimiter::availableIn($key))]);
            }
            RateLimiter::hit($key, 60);
        }

        /** @var Response */
        return $next($request);
    }

    /** Запросы, которые открывают сессию и без входа: страницы входа и приглашения, любой POST. */
    public static function isGuestPage(Request $request): bool
    {
        return $request->isMethod('POST') || ($request->isMethod('GET') && $request->is('login', 'invite/*'));
    }

    private function proxyHint(Request $request): void
    {
        if (! $request->headers->has('X-Forwarded-For')) {
            return;
        }
        $peer = $request->server('REMOTE_ADDR');
        if (! is_string($peer) || ! Net::isUntrustedPrivatePeer($peer, Boot::trustedProxies())) {
            return;
        }
        try {
            if (Cache::store('file')->add(self::HINT_KEY, 1, 24 * 3600)) {
                Log::warning('untrusted_proxy', [
                    'peer' => Net::maskIp($peer),
                    'hint' => 'X-Forwarded-For came from a private address outside TRUSTED_PROXIES: add the proxy address (/32) to TRUSTED_PROXIES, or all clients share one address',
                ]);
            }
        } catch (Throwable) {
            // подсказка не должна ронять запрос
        }
    }
}

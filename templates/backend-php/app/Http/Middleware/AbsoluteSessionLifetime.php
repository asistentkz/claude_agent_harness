<?php

namespace App\Http\Middleware;

use App\Models\User;
use App\Support\Respond;
use Closure;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Symfony\Component\HttpFoundation\Response;

/**
 * Абсолютный срок сессии: Laravel продлевает сессию при каждом запросе (простой — SESSION_LIFETIME),
 * а вход живёт не дольше 14 суток с момента входа. Отключённый пользователь теряет сессию сразу.
 * Закрытая сессия дальше не идёт: API — 401, браузер — на страницу входа. Стоит перед auth
 * (bootstrap/app.php, список приоритета), чтобы auth не пропустил вход, который уже истёк.
 */
final class AbsoluteSessionLifetime
{
    public const MAX_AGE = 14 * 24 * 3600;

    public const STARTED_AT = 'auth.started_at';

    public function handle(Request $request, Closure $next): Response
    {
        $user = Auth::user();
        if ($user instanceof User) {
            $started = $request->session()->get(self::STARTED_AT);
            $expired = ! is_int($started) || time() - $started >= self::MAX_AGE;
            if ($expired || $user->disabled_at !== null) {
                Auth::guard('web')->logout();
                $request->session()->invalidate();
                $request->session()->regenerateToken();

                return Respond::wantsJson($request) ? Respond::error($request, 401) : new RedirectResponse('/login', 303);
            }
        }

        /** @var Response */
        return $next($request);
    }
}

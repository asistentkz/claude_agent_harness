<?php

namespace App\Http\Controllers;

use App\Auth\LoginService;
use App\Http\Middleware\AbsoluteSessionLifetime;
use App\Support\Form;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Auth;

/**
 * Вход и выход. Регистрации нет: учётные записи — только по приглашению админа (guides/auth.md).
 * Переходы — относительным Location, как у Go: адрес не строится из заголовка Host.
 */
final class LoginController
{
    public const MSG_FAILED = 'Неверный логин или пароль';

    public function show(): Response
    {
        return response()->view('pages.login');
    }

    /** Любой отказ — одна страница и код 401; блок добавляет только Retry-After. Логин не повторяется. */
    public function login(Request $request, LoginService $service): Response|RedirectResponse
    {
        $result = $service->attempt(Form::text($request, 'login'), Form::text($request, 'password'), (string) $request->ip());
        if ($result->user === null) {
            $headers = $result->retryAfter > 0 ? ['Retry-After' => (string) $result->retryAfter] : [];

            return response()->view('pages.login', ['error' => self::MSG_FAILED], 401, $headers);
        }
        // Новая сессия и новый CSRF-токен при каждом входе: подсунутые до входа ничего не стоят.
        Auth::guard('web')->login($result->user);
        $request->session()->regenerateToken();
        $request->session()->put(AbsoluteSessionLifetime::STARTED_AT, time());

        return new RedirectResponse('/', 303);
    }

    public function logout(Request $request): RedirectResponse
    {
        Auth::guard('web')->logout();
        $request->session()->invalidate();
        $request->session()->regenerateToken();

        return new RedirectResponse('/login', 303);
    }
}

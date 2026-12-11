<?php

namespace App\Http\Controllers;

use App\Auth\Tokens;
use App\Support\Form;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/** Пароль по ссылке приглашения или сброса: /invite/{token}. */
final class InviteController
{
    public const MSG_BAD_LINK = 'Ссылка недействительна или устарела. Попросите администратора выдать новую.';

    public const MSG_RULES = 'Пароль не подходит: от 12 до 128 символов, не из списка частых и не совпадает с логином.';

    public function show(): Response
    {
        return response()->view('pages.set_password');
    }

    public function store(Request $request, Tokens $tokens, string $token): Response|RedirectResponse
    {
        return match ($tokens->setPassword($token, Form::text($request, 'password'))) {
            // относительный Location, как у Go: адрес не строится из заголовка Host
            Tokens::OK => new RedirectResponse('/login', 303),
            Tokens::WEAK => response()->view('pages.set_password', ['error' => self::MSG_RULES], 422),
            default => response()->view('pages.set_password', ['error' => self::MSG_BAD_LINK], 400),
        };
    }
}

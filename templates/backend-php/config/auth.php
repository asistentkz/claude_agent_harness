<?php

// Вход по приглашению: сессионный guard поверх таблицы users. Сброса пароля по почте нет —
// ссылки выдаёт админ (App\Auth\Tokens).

use App\Models\User;

return [
    'defaults' => ['guard' => 'web', 'passwords' => null],
    'guards' => [
        'web' => ['driver' => 'session', 'provider' => 'users'],
    ],
    'providers' => [
        'users' => ['driver' => 'eloquent', 'model' => User::class],
    ],
    'passwords' => [],
    'password_timeout' => 10800,
];

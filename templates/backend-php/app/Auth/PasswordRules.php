<?php

namespace App\Auth;

/**
 * Правила пароля (guides/auth.md): 12–128 символов без правил состава, не из частых, не логин.
 */
final class PasswordRules
{
    public const MIN = 12;

    public const MAX = 128;

    /** Частые пароли, которые проходят по длине; короче их и так отсекает длина. */
    private const COMMON = [
        'password1234', 'password12345', 'password123!', 'passwordpassword', 'password1password',
        '123456789012', '1234567890123', '12345678901234', '123456123456', '123123123123',
        '111111111111', '000000000000', '121212121212', '987654321098', '123456654321',
        'qwertyuiop12', 'qwertyuiopas', 'qwerty123456', 'qwertyqwerty', '1q2w3e4r5t6y',
        '1qaz2wsx3edc', 'zaq12wsxcde3', 'qazwsxedcrfv', 'asdfghjkl123', 'zxcvbnm12345',
        'abcdefghijkl', 'abc123abc123', 'aaaaaaaaaaaa', 'iloveyou1234', 'letmein12345',
        'welcome12345', 'changeme1234', 'adminadmin12', 'administrator', 'administrator1',
        'masterpassword', 'trustno1trustno1', 'monkey123456', 'dragon123456', 'football1234',
        'baseball1234', 'sunshine1234', 'princess1234', 'superman1234', 'starwars1234',
        'computer1234', 'internet1234', 'secret123456', 'default12345', 'testtesttest',
        'йцукенгшщзхъ', 'пароль123456', 'парольпароль', 'qwertyйцукен',
    ];

    /** Причина отказа (её можно показать) или null — пароль подходит. */
    public static function check(string $login, string $password): ?string
    {
        $n = mb_strlen($password);
        if ($n < self::MIN || $n > self::MAX) {
            return sprintf('must be %d to %d characters', self::MIN, self::MAX);
        }
        if (in_array(mb_strtolower($password), self::COMMON, true) || self::oneChar($password)) {
            return 'too common';
        }
        if ($login !== '' && Accounts::normalize($password) === Accounts::normalize($login)) {
            return 'equals the login';
        }

        return null;
    }

    private static function oneChar(string $s): bool
    {
        return count(array_unique(mb_str_split($s))) === 1;
    }
}

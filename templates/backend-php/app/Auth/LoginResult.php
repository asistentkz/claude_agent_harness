<?php

namespace App\Auth;

use App\Models\User;

/** Итог входа: пользователь или отказ; блок пары «логин + адрес» добавляет только Retry-After. */
final readonly class LoginResult
{
    private function __construct(public ?User $user, public int $retryAfter) {}

    public static function ok(User $user): self
    {
        return new self($user, 0);
    }

    public static function invalid(): self
    {
        return new self(null, 0);
    }

    public static function blocked(int $seconds): self
    {
        return new self(null, max(1, $seconds));
    }
}

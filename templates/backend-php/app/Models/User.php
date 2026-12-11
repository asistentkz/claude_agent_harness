<?php

namespace App\Models;

use Illuminate\Auth\Authenticatable;
use Illuminate\Contracts\Auth\Authenticatable as AuthenticatableContract;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * Учётная запись (таблица users, guides/auth.md §2). Пароль — только хеш argon2id; пустой хеш —
 * пароль ещё не задан по приглашению.
 *
 * @property int $id
 * @property string $login
 * @property string $password_hash
 * @property string $role
 * @property Carbon|null $disabled_at
 * @property Carbon $created_at
 */
class User extends Model implements AuthenticatableContract
{
    use Authenticatable;

    public const ROLE_ADMIN = 'admin';

    public const ROLE_USER = 'user';

    public $timestamps = false;

    // роль и хеш пароля массово не заполняются: только forceFill в коде учётных записей (App\Auth\Accounts)
    protected $fillable = ['login'];

    protected $hidden = ['password_hash'];

    /**
     * «Запомнить меня» нет: вход живёт в сессии с абсолютным сроком. Метод, а не свойство:
     * своё значение свойства трейта Authenticatable PHP не даёт задать (фатальная ошибка загрузки).
     */
    public function getRememberTokenName(): string
    {
        return '';
    }

    public function getAuthPasswordName(): string
    {
        return 'password_hash';
    }

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return ['disabled_at' => 'datetime', 'created_at' => 'datetime'];
    }
}

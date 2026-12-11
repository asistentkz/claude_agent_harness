<?php

namespace App\Auth;

use App\Models\User;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\Hash;
use InvalidArgumentException;
use RuntimeException;

/**
 * Учётные записи. Саморегистрации нет: первый админ — только из CLI (admin:first), остальные —
 * по приглашению админа.
 */
final class Accounts
{
    public const MAX_LOGIN = 254;

    public function __construct(private readonly Tokens $tokens) {}

    /** "  Boss@Example.COM " → "boss@example.com". */
    public static function normalize(string $login): string
    {
        return mb_strtolower(trim($login));
    }

    public static function validLogin(string $login): bool
    {
        $n = mb_strlen($login);

        return $n > 0 && $n <= self::MAX_LOGIN;
    }

    /** Учётная запись с паролем (CLI, тесты, инструменты админа). */
    public function createUser(string $login, string $password, string $role): User
    {
        $login = self::normalize($login);
        if (! self::validLogin($login)) {
            throw new InvalidArgumentException('login must be 1 to 254 characters');
        }
        if (! in_array($role, [User::ROLE_ADMIN, User::ROLE_USER], true)) {
            throw new InvalidArgumentException("unknown role {$role}");
        }
        if (($why = PasswordRules::check($login, $password)) !== null) {
            throw new InvalidArgumentException("weak password: {$why}");
        }

        return self::newUser($login, Hash::make($password), $role);
    }

    /** Роль и хеш — через forceFill: в $fillable модели их нет. */
    private static function newUser(string $login, string $hash, string $role): User
    {
        $user = new User;
        $user->forceFill(['login' => $login, 'password_hash' => $hash, 'role' => $role])->save();

        return $user;
    }

    public function hasAdmin(): bool
    {
        return User::query()->where('role', User::ROLE_ADMIN)->exists();
    }

    /** Первый админ без пароля → токен приглашения. Только пока админа нет. */
    public function createFirstAdmin(string $login): string
    {
        if ($this->hasAdmin()) {
            throw new RuntimeException('an admin already exists');
        }

        return $this->invite($login, User::ROLE_ADMIN, null);
    }

    /** Пользователь без пароля → токен приглашения (7 суток). */
    public function invite(string $login, string $role = User::ROLE_USER, ?int $createdBy = null): string
    {
        $login = self::normalize($login);
        if (! self::validLogin($login)) {
            throw new InvalidArgumentException('login must be 1 to 254 characters');
        }
        try {
            $user = self::newUser($login, '', $role);
        } catch (UniqueConstraintViolationException) {
            throw new RuntimeException("user {$login} already exists");
        }

        return $this->tokens->issue($user->id, Tokens::INVITE, $createdBy);
    }
}

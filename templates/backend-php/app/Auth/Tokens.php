<?php

namespace App\Auth;

use App\Models\User;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;

/**
 * Одноразовые ссылки: приглашение (7 суток) и сброс (1 час). В базе — только SHA-256 токена;
 * новая ссылка гасит прежнюю того же вида.
 */
final class Tokens
{
    public const INVITE = 'invite';

    public const RESET = 'reset';

    public const TTL = [self::INVITE => 7 * 24 * 3600, self::RESET => 3600];

    // итог setPassword
    public const OK = 'ok';

    public const WEAK = 'weak';

    public const INVALID = 'invalid';

    public static function hash(string $token): string
    {
        return hash('sha256', $token);
    }

    public static function random(): string
    {
        return rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
    }

    /** Новая ссылка для пользователя → открытый токен (он есть только у владельца). */
    public function issue(int $userId, string $kind, ?int $createdBy = null): string
    {
        $now = Carbon::now();
        DB::table('auth_tokens')->where('user_id', $userId)->where('kind', $kind)->whereNull('used_at')->update(['used_at' => $now]);
        $token = self::random();
        DB::table('auth_tokens')->insert([
            'kind' => $kind,
            'token_hash' => self::hash($token),
            'user_id' => $userId,
            'expires_at' => $now->copy()->addSeconds(self::TTL[$kind]),
            'created_by' => $createdBy,
        ]);

        return $token;
    }

    /**
     * Пароль по ссылке приглашения или сброса. Правила проверяются до траты ссылки: отклонённый
     * пароль ссылку не сжигает. Неизвестная, использованная и просроченная ссылка — один ответ.
     * Все сессии пользователя закрываются.
     */
    public function setPassword(string $token, string $password): string
    {
        $row = DB::table('auth_tokens')->where('token_hash', self::hash($token))->first();
        if ($row === null || $row->used_at !== null || Carbon::parse($row->expires_at)->lte(Carbon::now())) {
            return self::INVALID;
        }
        $user = User::query()->whereKey((int) $row->user_id)->first();
        if ($user === null || $user->disabled_at !== null) {
            return self::INVALID;
        }
        if (PasswordRules::check($user->login, $password) !== null) {
            return self::WEAK;
        }
        $hash = Hash::make($password);
        $done = DB::transaction(function () use ($row, $user, $hash): bool {
            $spent = DB::update('UPDATE auth_tokens SET used_at = now() WHERE id = ? AND used_at IS NULL', [$row->id]);
            if ($spent !== 1) {
                return false;
            }
            DB::table('users')->where('id', $user->id)->update(['password_hash' => $hash]);

            return true;
        });
        if (! $done) {
            return self::INVALID;
        }
        DB::table('sessions')->where('user_id', $user->id)->delete();
        Log::info('password_changed', ['user_id' => $user->id, 'via' => $row->kind]);

        return self::OK;
    }
}

<?php

namespace App\Auth;

use App\Models\User;
use App\Support\Net;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Вход по паролю. Любой отказ — один ответ (invalid), и каждая ветка платит за одну проверку
 * хеша: ни ответ, ни время не выдают, есть ли такой логин.
 */
final class LoginService
{
    /**
     * Хеш-заглушка с теми же параметрами, что настоящие (config/hashing.php): неизвестный логин
     * стоит столько же, сколько неверный пароль. Пароль к ней случайный и нигде не хранится.
     * Подняли параметры хеширования — пересоздай заглушку (тест LoginServiceTest это заметит).
     */
    public const DUMMY_HASH = '$argon2id$v=19$m=65536,t=3,p=1$M1Nmb2NYd3RJOW1sY2g5Rw$a4bXsHK4uYiLyRqrW/pmCOMJnStvkZl9up3bQd75rXU';

    public function __construct(private readonly LoginThrottle $throttle) {}

    public function attempt(string $login, string $password, string $ip): LoginResult
    {
        $login = Accounts::normalize($login);
        $now = time();

        if (! Accounts::validLogin($login)) {
            $this->verify(self::DUMMY_HASH, $password);

            return LoginResult::invalid();
        }

        // неудача записана заранее: параллельные попытки не обгонят счётчик
        $key = Net::attemptKey($ip);
        $blocked = $this->throttle->reserve($login, $key, $now);
        if ($blocked > 0) {
            Log::warning('login_blocked', ['login' => self::logId($login), 'ip' => Net::maskIp($ip)]);

            return LoginResult::blocked($blocked);
        }

        $user = User::query()->where('login', $login)->first();
        $usable = $user !== null && $user->password_hash !== '' && $user->disabled_at === null;
        $hash = $usable ? $user->password_hash : self::DUMMY_HASH;
        $ok = $this->verify($hash, $password);

        if (! $usable || ! $ok) {
            Log::info('login_failed', ['login' => self::logId($login), 'ip' => Net::maskIp($ip)]);

            return LoginResult::invalid();
        }

        $this->throttle->clear($login, $key);
        if (Hash::needsRehash($hash)) {
            $user->forceFill(['password_hash' => Hash::make($password)])->save();
        }

        return LoginResult::ok($user);
    }

    /** Битый хеш в базе — отказ и запись в журнал, а не исключение наружу. */
    private function verify(string $hash, string $password): bool
    {
        try {
            return Hash::check($password, $hash);
        } catch (Throwable) {
            Log::error('auth: stored password hash is unreadable');

            return false;
        }
    }

    /** Логин в журнале: можно сгруппировать события, нельзя прочитать обратно. */
    public static function logId(string $login): string
    {
        return substr(hash('sha256', $login), 0, 12);
    }
}

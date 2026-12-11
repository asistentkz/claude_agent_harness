<?php

namespace App\Console\Commands;

use App\Auth\LoginThrottle;
use Illuminate\Console\Command;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Чистка таблиц входа, чтобы они не росли вечно: мёртвые сессии, пары попыток без дела дольше
 * самого длинного блока, ссылки, истёкшие месяц назад. Под advisory lock: две копии сервиса
 * не делают одну работу дважды. Запускает планировщик (routes/console.php) раз в час.
 */
final class AuthCleanup extends Command
{
    public const LOCK = 1001;

    protected $signature = 'auth:cleanup';

    protected $description = 'Удалить истёкшие сессии, старые попытки входа и ссылки';

    public function handle(): int
    {
        $got = DB::selectOne('SELECT pg_try_advisory_lock(?) AS ok', [self::LOCK]);
        // pdo_pgsql отдаёт boolean как true; старые сборки — как 't'
        if ($got === null || ! in_array($got->ok, [true, 't', 1], true)) {
            $this->line('auth:cleanup: another copy is running');

            return 0;
        }
        try {
            $now = Carbon::now();
            $idle = $now->getTimestamp() - (int) config('session.lifetime') * 60;
            DB::table('sessions')->where('last_activity', '<', $idle)->delete();
            DB::delete(
                'DELETE FROM login_attempts WHERE (blocked_until IS NULL AND window_started_at IS NULL) OR GREATEST(blocked_until, window_started_at) < ?',
                [$now->copy()->subSeconds(LoginThrottle::MAX_BLOCK)->toIso8601String()],
            );
            DB::table('auth_tokens')->where('expires_at', '<', $now->copy()->subDays(30)->toIso8601String())->delete();
        } finally {
            DB::select('SELECT pg_advisory_unlock(?)', [self::LOCK]);
        }

        return 0;
    }
}

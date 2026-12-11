<?php

namespace App\Auth;

use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Блок пары «логин + адрес»: 5 неудач за 15 минут — блок на 15 минут, каждый следующий подряд
 * вдвое дольше, до суток. Серия кончается только успешным входом. Таблица login_attempts.
 *
 * Неудача резервируется ДО сверки пароля (reserve) и снимается при успехе (clear): параллельные
 * попытки не проскакивают между проверкой блока и записью неудачи.
 */
final class LoginThrottle
{
    public const MAX_FAILURES = 5;

    public const WINDOW = 15 * 60;

    public const BLOCK = 15 * 60;

    public const MAX_BLOCK = 24 * 3600;

    /**
     * Пара после ещё одной неудачи (время — секунды Unix, null — нет).
     *
     * @param  array{failed_count: int, window_started_at: ?int, blocked_until: ?int, blocks: int}  $a
     * @return array{failed_count: int, window_started_at: ?int, blocked_until: ?int, blocks: int}
     */
    public static function next(array $a, int $now): array
    {
        if ($a['window_started_at'] === null || $now - $a['window_started_at'] > self::WINDOW) {
            $a['failed_count'] = 0;
            $a['window_started_at'] = $now;
        }
        $a['failed_count']++;
        if ($a['failed_count'] >= self::MAX_FAILURES) {
            $a['blocks']++;
            $block = self::BLOCK;
            for ($i = 1; $i < $a['blocks'] && $block < self::MAX_BLOCK; $i++) {
                $block *= 2;
            }
            $a['blocked_until'] = $now + min($block, self::MAX_BLOCK);
            $a['failed_count'] = 0;
            $a['window_started_at'] = null;
        }

        return $a;
    }

    /**
     * Решение по строке пары: заблокирована — секунды до конца блока и без изменений;
     * иначе — пара с зарезервированной неудачей.
     *
     * @param  array{failed_count: int, window_started_at: ?int, blocked_until: ?int, blocks: int}  $a
     * @return array{blocked: int, next: array{failed_count: int, window_started_at: ?int, blocked_until: ?int, blocks: int}|null}
     */
    public static function decide(array $a, int $now): array
    {
        if ($a['blocked_until'] !== null && $a['blocked_until'] > $now) {
            return ['blocked' => $a['blocked_until'] - $now, 'next' => null];
        }

        return ['blocked' => 0, 'next' => self::next($a, $now)];
    }

    /**
     * Одной транзакцией со строкой пары под FOR UPDATE: блок — секунды до его конца (неудача не
     * пишется); иначе неудача записана заранее и 0. Успешный вход снимает её через clear().
     */
    public function reserve(string $login, string $key, int $now): int
    {
        return DB::transaction(function () use ($login, $key, $now): int {
            DB::insert('INSERT INTO login_attempts (login, ip) VALUES (?, ?) ON CONFLICT (login, ip) DO NOTHING', [$login, $key]);
            $row = DB::selectOne('SELECT failed_count, window_started_at, blocked_until, blocks FROM login_attempts WHERE login = ? AND ip = ? FOR UPDATE', [$login, $key]);
            $ts = static fn (mixed $v): ?int => $v === null ? null : Carbon::parse((string) $v)->getTimestamp();
            $decision = self::decide([
                'failed_count' => (int) $row->failed_count,
                'window_started_at' => $ts($row->window_started_at),
                'blocked_until' => $ts($row->blocked_until),
                'blocks' => (int) $row->blocks,
            ], $now);
            $next = $decision['next'];
            if ($next === null) {
                return $decision['blocked'];
            }
            $at = static fn (?int $v): ?string => $v === null ? null : Carbon::createFromTimestampUTC($v)->toIso8601String();
            DB::update(
                'UPDATE login_attempts SET failed_count = ?, window_started_at = ?, blocked_until = ?, blocks = ? WHERE login = ? AND ip = ?',
                [$next['failed_count'], $at($next['window_started_at']), $at($next['blocked_until']), $next['blocks'], $login, $key],
            );

            return 0;
        });
    }

    public function clear(string $login, string $key): void
    {
        DB::table('login_attempts')->where('login', $login)->where('ip', $key)->delete();
    }
}

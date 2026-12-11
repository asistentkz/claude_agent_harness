<?php

namespace Tests\Unit\Auth;

use App\Auth\LoginThrottle;
use PHPUnit\Framework\TestCase;

final class LoginThrottleTest extends TestCase
{
    private const FRESH = ['failed_count' => 0, 'window_started_at' => null, 'blocked_until' => null, 'blocks' => 0];

    public function test_five_failures_in_window_block_for_fifteen_minutes(): void
    {
        $a = self::FRESH;
        for ($i = 0; $i < 4; $i++) {
            $a = LoginThrottle::next($a, 1000 + $i);
            $this->assertNull($a['blocked_until']);
        }
        $a = LoginThrottle::next($a, 1010);
        $this->assertSame(1010 + 15 * 60, $a['blocked_until']);
        $this->assertSame(1, $a['blocks']);
        $this->assertSame(0, $a['failed_count']);
    }

    public function test_window_restarts_after_fifteen_minutes(): void
    {
        $a = LoginThrottle::next(self::FRESH, 1000);
        $a = LoginThrottle::next($a, 1000 + 15 * 60 + 1);
        $this->assertSame(1, $a['failed_count']);
        $this->assertSame(1000 + 15 * 60 + 1, $a['window_started_at']);
    }

    public function test_decide_reserves_a_failure_unless_blocked(): void
    {
        $d = LoginThrottle::decide(self::FRESH, 1000);
        $this->assertSame(0, $d['blocked']);
        $this->assertSame(1, $d['next']['failed_count'] ?? null, 'неудача записана до сверки пароля');

        $blocked = ['failed_count' => 0, 'window_started_at' => null, 'blocked_until' => 1900, 'blocks' => 1];
        $d = LoginThrottle::decide($blocked, 1000);
        $this->assertSame(900, $d['blocked']);
        $this->assertNull($d['next'], 'в блоке счётчик не растёт');

        $d = LoginThrottle::decide($blocked, 1900);
        $this->assertSame(0, $d['blocked'], 'блок кончился');
        $this->assertSame(1, $d['next']['failed_count'] ?? null);
    }

    public function test_each_next_block_doubles_up_to_a_day(): void
    {
        $a = self::FRESH;
        $now = 0;
        $lengths = [];
        for ($block = 0; $block < 10; $block++) {
            for ($i = 0; $i < 5; $i++) {
                $a = LoginThrottle::next($a, $now);
            }
            $lengths[] = $a['blocked_until'] - $now;
            $now = (int) $a['blocked_until'];
        }
        $this->assertSame([900, 1800, 3600, 7200, 14400, 28800, 57600, 86400, 86400, 86400], $lengths);
    }
}

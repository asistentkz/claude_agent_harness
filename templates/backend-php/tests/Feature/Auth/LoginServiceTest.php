<?php

namespace Tests\Feature\Auth;

use App\Auth\Accounts;
use App\Auth\LoginService;
use App\Auth\LoginThrottle;
use App\Models\User;
use Tests\DatabaseTestCase;

final class LoginServiceTest extends DatabaseTestCase
{
    private const PASSWORD = 'Zelenyy-Kaktus-Na-Okne-7';

    private function service(): LoginService
    {
        return app(LoginService::class);
    }

    private function user(string $login = 'anna'): User
    {
        return app(Accounts::class)->createUser($login, self::PASSWORD, User::ROLE_USER);
    }

    public function test_right_password_signs_in_and_hash_is_argon2id(): void
    {
        $u = $this->user(' Anna ');
        $this->assertSame('anna', $u->login);
        $this->assertStringStartsWith('$argon2id$v=19$m=65536,t=3,p=1$', $u->password_hash);
        $r = $this->service()->attempt('ANNA', self::PASSWORD, '203.0.113.7');
        $this->assertSame($u->id, $r->user?->id);
    }

    public function test_unknown_login_and_wrong_password_answer_the_same(): void
    {
        $this->user();
        $unknown = $this->service()->attempt('net-takogo', self::PASSWORD, '203.0.113.7');
        $wrong = $this->service()->attempt('anna', 'Neverno-Sovsem-1', '203.0.113.7');
        $this->assertEquals($unknown, $wrong);
        $this->assertNull($wrong->user);
        $this->assertSame(0, $wrong->retryAfter);
    }

    public function test_five_failures_block_the_pair_even_for_the_right_password(): void
    {
        $this->user();
        for ($i = 0; $i < LoginThrottle::MAX_FAILURES; $i++) {
            $this->service()->attempt('anna', 'Neverno-Sovsem-1', '203.0.113.7');
        }
        $r = $this->service()->attempt('anna', self::PASSWORD, '203.0.113.7');
        $this->assertNull($r->user);
        $this->assertGreaterThan(800, $r->retryAfter);
        // другой адрес той же пары не заблокирован
        $this->assertNotNull($this->service()->attempt('anna', self::PASSWORD, '198.51.100.1')->user);
    }

    public function test_failure_is_reserved_before_the_check_and_success_clears_it(): void
    {
        $this->user();
        $this->assertSame(0, app(LoginThrottle::class)->reserve('anna', '203.0.113.7', time()));
        $this->assertDatabaseHas('login_attempts', ['login' => 'anna', 'ip' => '203.0.113.7', 'failed_count' => 1]);
        $this->assertNotNull($this->service()->attempt('anna', self::PASSWORD, '203.0.113.7')->user);
        $this->assertDatabaseMissing('login_attempts', ['login' => 'anna']);
    }

    public function test_blocked_pair_does_not_grow_the_counter(): void
    {
        $this->user();
        for ($i = 0; $i < LoginThrottle::MAX_FAILURES; $i++) {
            $this->service()->attempt('anna', 'Neverno-Sovsem-1', '203.0.113.7');
        }
        $this->assertGreaterThan(0, app(LoginThrottle::class)->reserve('anna', '203.0.113.7', time()));
        $this->assertDatabaseHas('login_attempts', ['login' => 'anna', 'failed_count' => 0, 'blocks' => 1]);
    }

    public function test_success_clears_failures(): void
    {
        $this->user();
        $this->service()->attempt('anna', 'Neverno-Sovsem-1', '203.0.113.7');
        $this->service()->attempt('anna', self::PASSWORD, '203.0.113.7');
        $this->assertDatabaseMissing('login_attempts', ['login' => 'anna']);
    }

    public function test_disabled_user_and_user_without_password_are_refused(): void
    {
        $u = $this->user();
        $u->forceFill(['disabled_at' => now()])->save();
        $this->assertNull($this->service()->attempt('anna', self::PASSWORD, '203.0.113.7')->user);
        app(Accounts::class)->invite('boris');
        $this->assertNull($this->service()->attempt('boris', '', '203.0.113.7')->user);
    }
}

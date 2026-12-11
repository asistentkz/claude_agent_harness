<?php

namespace Tests\Feature\Console\Commands;

use App\Auth\Accounts;
use App\Auth\Tokens;
use Illuminate\Support\Facades\DB;
use Tests\DatabaseTestCase;

final class AuthCleanupTest extends DatabaseTestCase
{
    public function test_removes_what_can_no_longer_be_used(): void
    {
        $token = app(Accounts::class)->invite('anna');
        DB::table('auth_tokens')->where('token_hash', Tokens::hash($token))->update(['expires_at' => now()->subDays(31)]);
        DB::table('sessions')->insert(['id' => 'old', 'payload' => '', 'last_activity' => time() - 2 * 86400]);
        DB::table('sessions')->insert(['id' => 'fresh', 'payload' => '', 'last_activity' => time()]);
        DB::table('login_attempts')->insert(['login' => 'anna', 'ip' => '203.0.113.7', 'window_started_at' => now()->subDays(2)]);

        $this->command('auth:cleanup')->assertExitCode(0);

        $this->assertDatabaseMissing('auth_tokens', ['token_hash' => Tokens::hash($token)]);
        $this->assertDatabaseMissing('sessions', ['id' => 'old']);
        $this->assertDatabaseHas('sessions', ['id' => 'fresh']);
        $this->assertDatabaseMissing('login_attempts', ['login' => 'anna']);
    }
}

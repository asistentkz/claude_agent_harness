<?php

namespace Tests\Feature\Auth;

use App\Auth\Accounts;
use App\Auth\Tokens;
use App\Models\User;
use Illuminate\Support\Facades\DB;
use Tests\DatabaseTestCase;

final class TokensTest extends DatabaseTestCase
{
    public function test_weak_password_keeps_the_link_and_used_link_is_dead(): void
    {
        $token = app(Accounts::class)->invite('anna');
        $tokens = app(Tokens::class);
        $this->assertSame(Tokens::WEAK, $tokens->setPassword($token, '123'));
        $this->assertSame(Tokens::OK, $tokens->setPassword($token, 'Zelenyy-Kaktus-Na-Okne-7'));
        $this->assertSame(Tokens::INVALID, $tokens->setPassword($token, 'Zelenyy-Kaktus-Na-Okne-8'));
        $this->assertSame(Tokens::INVALID, $tokens->setPassword('net-takoy-ssylki', 'Zelenyy-Kaktus-Na-Okne-8'));
    }

    public function test_only_the_hash_is_stored(): void
    {
        $token = app(Accounts::class)->invite('anna');
        $this->assertDatabaseHas('auth_tokens', ['token_hash' => Tokens::hash($token), 'kind' => Tokens::INVITE]);
        $this->assertDatabaseMissing('auth_tokens', ['token_hash' => $token]);
    }

    public function test_expired_link_and_new_link_kills_the_old_one(): void
    {
        $user = app(Accounts::class)->createUser('anna', 'Zelenyy-Kaktus-Na-Okne-7', User::ROLE_USER);
        $tokens = app(Tokens::class);
        $old = $tokens->issue($user->id, Tokens::RESET);
        $new = $tokens->issue($user->id, Tokens::RESET);
        $this->assertSame(Tokens::INVALID, $tokens->setPassword($old, 'Novyy-Parol-Dlya-Anny-1'));
        DB::table('auth_tokens')->where('token_hash', Tokens::hash($new))->update(['expires_at' => now()->subMinute()]);
        $this->assertSame(Tokens::INVALID, $tokens->setPassword($new, 'Novyy-Parol-Dlya-Anny-1'));
    }

    public function test_password_change_closes_every_session(): void
    {
        $user = app(Accounts::class)->createUser('anna', 'Zelenyy-Kaktus-Na-Okne-7', User::ROLE_USER);
        DB::table('sessions')->insert(['id' => 'abc', 'user_id' => $user->id, 'payload' => '', 'last_activity' => time()]);
        $tokens = app(Tokens::class);
        $this->assertSame(Tokens::OK, $tokens->setPassword($tokens->issue($user->id, Tokens::RESET), 'Novyy-Parol-Dlya-Anny-1'));
        $this->assertDatabaseMissing('sessions', ['user_id' => $user->id]);
    }
}

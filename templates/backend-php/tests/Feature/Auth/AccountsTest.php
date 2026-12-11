<?php

namespace Tests\Feature\Auth;

use App\Auth\Accounts;
use RuntimeException;
use Tests\DatabaseTestCase;

final class AccountsTest extends DatabaseTestCase
{
    public function test_first_admin_only_once(): void
    {
        $accounts = app(Accounts::class);
        $this->assertNotSame('', $accounts->createFirstAdmin('Boss'));
        $this->assertDatabaseHas('users', ['login' => 'boss', 'role' => 'admin', 'password_hash' => '']);
        $this->expectException(RuntimeException::class);
        $accounts->createFirstAdmin('second');
    }

    public function test_invite_of_an_existing_login_is_refused(): void
    {
        app(Accounts::class)->invite('anna');
        $this->expectException(RuntimeException::class);
        app(Accounts::class)->invite('ANNA');
    }
}

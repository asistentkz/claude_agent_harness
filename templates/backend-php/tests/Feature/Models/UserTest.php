<?php

namespace Tests\Feature\Models;

use App\Models\User;
use Tests\TestCase;

final class UserTest extends TestCase
{
    public function test_role_and_password_hash_are_not_mass_assignable(): void
    {
        $user = (new User)->fill(['login' => 'anna', 'role' => User::ROLE_ADMIN, 'password_hash' => 'x']);
        $this->assertSame('anna', $user->login);
        $this->assertNull($user->getAttribute('role'), 'роль из формы не назначается');
        $this->assertNull($user->getAttribute('password_hash'));
    }
}

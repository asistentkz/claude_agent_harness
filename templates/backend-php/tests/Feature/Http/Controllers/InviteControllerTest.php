<?php

namespace Tests\Feature\Http\Controllers;

use App\Auth\Accounts;
use Tests\DatabaseTestCase;

final class InviteControllerTest extends DatabaseTestCase
{
    public function test_invite_weak_then_set_then_reused(): void
    {
        $path = '/invite/'.app(Accounts::class)->createFirstAdmin('boss');
        $this->get($path)->assertOk()->assertSee('data-qa="screen_set_password"', false);
        $this->post($path, ['password' => '123'])->assertStatus(422)->assertSee('data-qa="set_password_error"', false);
        $this->post($path, ['password' => 'Zelenyy-Kaktus-Na-Okne-7'])->assertStatus(303)->assertRedirect('/login');
        $this->get($path)->assertOk();
        $this->post($path, ['password' => 'Zelenyy-Kaktus-Na-Okne-8'])->assertStatus(400);
    }

    public function test_location_is_relative_and_array_password_is_not_500(): void
    {
        $path = '/invite/'.app(Accounts::class)->createFirstAdmin('boss');
        $this->post($path, ['password' => ['Zelenyy-Kaktus-Na-Okne-7']])->assertStatus(422);
        $res = $this->post($path, ['password' => 'Zelenyy-Kaktus-Na-Okne-7'], ['Host' => 'evil.example'])->assertStatus(303);
        $this->assertSame('/login', $res->headers->get('Location'));
    }
}

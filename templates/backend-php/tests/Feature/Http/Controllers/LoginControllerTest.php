<?php

namespace Tests\Feature\Http\Controllers;

use App\Auth\Accounts;
use App\Http\Middleware\AbsoluteSessionLifetime;
use App\Models\User;
use Tests\DatabaseTestCase;

final class LoginControllerTest extends DatabaseTestCase
{
    private const PASSWORD = 'Zelenyy-Kaktus-Na-Okne-7';

    private function user(): User
    {
        return app(Accounts::class)->createUser('anna', self::PASSWORD, User::ROLE_USER);
    }

    public function test_login_page_has_labels_and_is_not_cached(): void
    {
        $res = $this->get('/login')->assertOk();
        foreach (['screen_login', 'login_username', 'login_password', 'login_submit'] as $qa) {
            $res->assertSee('data-qa="'.$qa.'"', false);
        }
        $res->assertSee('name="_token"', false);
        $this->assertStringContainsString('no-store', (string) $res->headers->get('Cache-Control'));
    }

    public function test_failed_sign_in_is_one_401_page(): void
    {
        $this->user();
        $unknown = $this->post('/login', ['login' => 'net-takogo', 'password' => self::PASSWORD])->assertStatus(401);
        $wrong = $this->post('/login', ['login' => 'anna', 'password' => 'Neverno-Sovsem-1'])->assertStatus(401);
        $strip = fn (string $s): string => (string) preg_replace('/value="[^"]*"/', 'value=""', $s);
        $this->assertSame($strip((string) $unknown->getContent()), $strip((string) $wrong->getContent()));
        $wrong->assertSee('data-qa="login_error"', false);
        $wrong->assertDontSee('anna');
    }

    public function test_sign_in_redirects_home_with_303(): void
    {
        $this->user();
        $res = $this->post('/login', ['login' => 'anna', 'password' => self::PASSWORD], ['Host' => 'evil.example'])->assertStatus(303);
        $this->assertSame('/', $res->headers->get('Location'), 'относительный Location: адрес не строится из Host');
        $this->assertAuthenticated();
    }

    public function test_sign_in_gives_a_new_csrf_token(): void
    {
        $this->user();
        $this->get('/login')->assertOk();
        $before = session()->token();
        $this->post('/login', ['login' => 'anna', 'password' => self::PASSWORD])->assertStatus(303);
        $this->assertNotSame($before, session()->token());
    }

    public function test_array_in_a_form_field_is_401_not_500(): void
    {
        $this->user();
        $this->post('/login', ['login' => ['anna'], 'password' => self::PASSWORD])->assertStatus(401);
        $this->post('/login', ['login' => 'anna', 'password' => [self::PASSWORD]])->assertStatus(401);
    }

    public function test_home_needs_sign_in(): void
    {
        $this->get('/')->assertStatus(303)->assertRedirect('/login');
        $this->getJson('/')->assertStatus(401)->assertJsonStructure(['error', 'request_id'])->assertJson(['error' => 'unauthorized']);
    }

    public function test_home_and_logout(): void
    {
        $user = $this->user();
        $this->actingAs($user)->withSession([AbsoluteSessionLifetime::STARTED_AT => time()]);
        $this->get('/')->assertOk()->assertSee('data-qa="screen_home"', false)->assertSee('anna');
        $this->post('/logout')->assertStatus(303)->assertRedirect('/login');
        $this->assertGuest();
    }

    public function test_session_older_than_14_days_is_closed(): void
    {
        $user = $this->user();
        $this->actingAs($user)->withSession([AbsoluteSessionLifetime::STARTED_AT => time() - AbsoluteSessionLifetime::MAX_AGE]);
        $this->get('/')->assertStatus(303)->assertRedirect('/login');
    }

    public function test_closed_session_stops_before_the_page_even_without_auth(): void
    {
        $user = $this->user();
        $user->forceFill(['disabled_at' => now()])->save();
        $this->actingAs($user)->withSession([AbsoluteSessionLifetime::STARTED_AT => time()]);
        // /login без auth: раньше страница отдавалась, теперь закрытая сессия дальше не идёт
        $res = $this->get('/login')->assertStatus(303);
        $this->assertSame('/login', $res->headers->get('Location'));
        $this->assertGuest();
    }
}

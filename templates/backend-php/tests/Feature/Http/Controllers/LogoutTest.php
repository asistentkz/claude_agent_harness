<?php

namespace Tests\Feature\Http\Controllers;

use App\Http\Controllers\LoginController;
use Illuminate\Http\Request;
use Tests\TestCase;

/** Без базы: выход ведёт на /login относительным адресом, а не собранным из заголовка Host. */
final class LogoutTest extends TestCase
{
    public function test_logout_location_is_relative(): void
    {
        config(['session.driver' => 'array']);
        $request = Request::create('http://evil.example/logout', 'POST');
        $session = app('session')->driver();
        $session->start();
        $request->setLaravelSession($session);
        $this->app->instance('request', $request);
        $res = (new LoginController)->logout($request);
        $this->assertSame(303, $res->getStatusCode());
        $this->assertSame('/login', $res->headers->get('Location'));
    }
}

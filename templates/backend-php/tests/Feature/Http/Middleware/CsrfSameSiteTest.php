<?php

namespace Tests\Feature\Http\Middleware;

use Illuminate\Contracts\Encryption\Encrypter;
use Illuminate\Foundation\Http\Middleware\PreventRequestForgery;
use Illuminate\Http\Request;
use Illuminate\Session\TokenMismatchException;
use Tests\TestCase;

/** CSRF без токена: same-origin принимается, соседний поддомен (same-site) — нет, как у Go. */
final class CsrfSameSiteTest extends TestCase
{
    private function middleware(): PreventRequestForgery
    {
        // в тестах Laravel CSRF отключает сам — здесь проверка как на сервере
        return new class(app(), app(Encrypter::class)) extends PreventRequestForgery
        {
            protected function runningUnitTests()
            {
                return false;
            }
        };
    }

    private function postFrom(string $site): Request
    {
        config(['session.driver' => 'array']);
        $request = Request::create('/login', 'POST', ['login' => 'anna'], server: ['HTTP_SEC_FETCH_SITE' => $site]);
        $session = app('session')->driver();
        $session->start();
        $request->setLaravelSession($session);

        return $request;
    }

    public function test_same_site_without_token_is_refused(): void
    {
        $this->expectException(TokenMismatchException::class);
        $this->middleware()->handle($this->postFrom('same-site'), fn () => response('ok'));
    }

    public function test_cross_site_without_token_is_refused(): void
    {
        $this->expectException(TokenMismatchException::class);
        $this->middleware()->handle($this->postFrom('cross-site'), fn () => response('ok'));
    }

    public function test_same_origin_passes(): void
    {
        $res = $this->middleware()->handle($this->postFrom('same-origin'), fn () => response('ok'));
        $this->assertSame('ok', $res->getContent());
    }
}

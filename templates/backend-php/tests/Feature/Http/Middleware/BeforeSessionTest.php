<?php

namespace Tests\Feature\Http\Middleware;

use App\Http\Middleware\BeforeSession;
use Illuminate\Foundation\Http\Kernel;
use Illuminate\Http\Middleware\TrustProxies;
use Illuminate\Http\Request;
use Illuminate\Log\Events\MessageLogged;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\RateLimiter;
use Tests\TestCase;

/** Без базы: маршрутов входа нет (404), но BeforeSession стоит раньше маршрутизации и сессии. */
final class BeforeSessionTest extends TestCase
{
    public function test_global_after_trust_proxies(): void
    {
        $kernel = app(\Illuminate\Contracts\Http\Kernel::class);
        $this->assertInstanceOf(Kernel::class, $kernel);
        $global = $kernel->getGlobalMiddleware();
        $at = array_search(BeforeSession::class, $global, true);
        $this->assertIsInt($at, 'BeforeSession — глобальный, до сессии группы web');
        $this->assertGreaterThan(array_search(TrustProxies::class, $global, true), $at, 'адрес клиента уже разобран');
    }

    public function test_guest_pages(): void
    {
        $this->assertTrue(BeforeSession::isGuestPage(Request::create('/login')));
        $this->assertTrue(BeforeSession::isGuestPage(Request::create('/invite/abc')));
        $this->assertTrue(BeforeSession::isGuestPage(Request::create('/anything', 'POST')));
        $this->assertFalse(BeforeSession::isGuestPage(Request::create('/healthz')));
        $this->assertFalse(BeforeSession::isGuestPage(Request::create('/static/app.css')));
    }

    public function test_guest_requests_are_limited_per_address_and_ipv6_by_64(): void
    {
        RateLimiter::clear('guest:2001:db8:1:2::/64');
        $ip = ['REMOTE_ADDR' => '2001:db8:1:2::10'];
        for ($i = 0; $i < BeforeSession::GUEST_PER_MINUTE; $i++) {
            $this->withServerVariables($ip)->post('/x')->assertNotFound();
        }
        // соседний адрес той же сети /64 — тот же клиент
        $res = $this->withServerVariables(['REMOTE_ADDR' => '2001:db8:1:2::99'])->postJson('/x')->assertStatus(429);
        $res->assertJson(['error' => 'rate_limited']);
        $this->assertNotNull($res->headers->get('Retry-After'));
        $this->assertNull($res->headers->get('Set-Cookie'), 'отказ — до сессии, cookie не выдаётся');
        $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.7'])->post('/x')->assertNotFound();
    }

    public function test_large_sign_in_form_is_413_before_the_session(): void
    {
        $res = $this->call('POST', '/login', [], [], [], ['CONTENT_LENGTH' => (string) (BeforeSession::MAX_FORM_BODY + 1), 'HTTP_ACCEPT' => 'application/json']);
        $res->assertStatus(413)->assertJson(['error' => 'too_large']);
    }

    public function test_forwarded_header_from_untrusted_private_peer_is_logged_once(): void
    {
        Cache::store('file')->forget('hint:untrusted-proxy');
        $hints = 0;
        Event::listen(MessageLogged::class, function (MessageLogged $e) use (&$hints): void {
            $hints += $e->message === 'untrusted_proxy' ? 1 : 0;
        });
        $peer = ['REMOTE_ADDR' => 'fd00::5'];
        $this->withServerVariables($peer)->get('/healthz', ['X-Forwarded-For' => '203.0.113.7'])->assertOk();
        $this->withServerVariables($peer)->get('/healthz', ['X-Forwarded-For' => '203.0.113.7'])->assertOk();
        $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.9'])->get('/healthz', ['X-Forwarded-For' => '198.51.100.1'])->assertOk();
        $this->assertSame(1, $hints, 'предупреждение — один раз, и только для частного адреса');
        Cache::store('file')->forget('hint:untrusted-proxy');
    }
}

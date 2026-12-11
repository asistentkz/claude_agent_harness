<?php

namespace Tests\Feature\Http\Middleware;

use App\Http\Middleware\AbsoluteSessionLifetime;
use App\Models\User;
use Illuminate\Contracts\Auth\Middleware\AuthenticatesRequests;
use Illuminate\Foundation\Http\Kernel;
use Illuminate\Http\Request;
use Illuminate\Session\Middleware\StartSession;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Auth;
use Symfony\Component\HttpFoundation\Response;
use Tests\TestCase;

/** Без базы: сессия в памяти, пользователь — модель без записи. Сценарии с базой — LoginControllerTest. */
final class AbsoluteSessionLifetimeTest extends TestCase
{
    public function test_runs_after_the_session_and_before_auth(): void
    {
        $kernel = app(\Illuminate\Contracts\Http\Kernel::class);
        $this->assertInstanceOf(Kernel::class, $kernel);
        $priority = $kernel->getMiddlewarePriority();
        $at = array_search(AbsoluteSessionLifetime::class, $priority, true);
        $this->assertIsInt($at, 'AbsoluteSessionLifetime в списке приоритета');
        $this->assertGreaterThan(array_search(StartSession::class, $priority, true), $at);
        $this->assertLessThan(array_search(AuthenticatesRequests::class, $priority, true), $at);
    }

    /** Запрос с сессией в памяти и вошедшим пользователем. */
    private function signedIn(?int $startedAt, bool $disabled = false, bool $json = false): Request
    {
        config(['session.driver' => 'array']);
        $request = Request::create('/', 'GET', server: $json ? ['HTTP_ACCEPT' => 'application/json'] : []);
        $session = app('session')->driver();
        $session->start();
        if ($startedAt !== null) {
            $session->put(AbsoluteSessionLifetime::STARTED_AT, $startedAt);
        }
        $request->setLaravelSession($session);
        $user = new User;
        // сырые атрибуты: приведение дат через forceFill спросило бы формат у подключения к базе
        $user->setRawAttributes(['id' => 7, 'login' => 'anna', 'role' => User::ROLE_USER, 'password_hash' => '', 'disabled_at' => $disabled ? Carbon::now() : null]);
        Auth::guard('web')->setUser($user);

        return $request;
    }

    private function handle(Request $request): Response
    {
        return (new AbsoluteSessionLifetime)->handle($request, function (): never {
            $this->fail('закрытая сессия не должна идти дальше');
        });
    }

    public function test_session_older_than_14_days_redirects_to_login_with_303(): void
    {
        $res = $this->handle($this->signedIn(time() - AbsoluteSessionLifetime::MAX_AGE));
        $this->assertSame(303, $res->getStatusCode());
        $this->assertSame('/login', $res->headers->get('Location'), 'относительный Location, как у Go');
        $this->assertNull(Auth::guard('web')->user());
    }

    public function test_disabled_user_loses_the_session_and_api_gets_401(): void
    {
        $res = $this->handle($this->signedIn(time(), disabled: true, json: true));
        $this->assertSame(401, $res->getStatusCode());
        $this->assertStringContainsString('"error":"unauthorized"', (string) $res->getContent());
    }

    public function test_session_without_start_time_is_closed(): void
    {
        $this->assertSame(303, $this->handle($this->signedIn(null))->getStatusCode());
    }

    public function test_fresh_session_goes_on(): void
    {
        $passed = false;
        (new AbsoluteSessionLifetime)->handle($this->signedIn(time() - 60), function () use (&$passed) {
            $passed = true;

            return response('ok');
        });
        $this->assertTrue($passed);
        $this->assertNotNull(Auth::guard('web')->user());
    }
}

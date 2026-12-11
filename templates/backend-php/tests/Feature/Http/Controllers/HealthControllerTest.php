<?php

namespace Tests\Feature\Http\Controllers;

use App\Http\Middleware\SecurityHeaders;
use Tests\TestCase;

final class HealthControllerTest extends TestCase
{
    public function test_healthz_is_ok_with_request_id_and_security_headers(): void
    {
        $res = $this->get('/healthz', ['X-Request-Id' => 'chuzhoy-nomer']);
        $res->assertOk()->assertExactJson(['status' => 'ok']);
        $this->assertMatchesRegularExpression('/^[0-9a-f]{16}$/', (string) $res->headers->get('X-Request-Id'));
        $res->assertHeader('X-Content-Type-Options', 'nosniff');
        $res->assertHeader('X-Frame-Options', 'DENY');
        $res->assertHeader('Referrer-Policy', 'no-referrer');
        $res->assertHeader('Content-Security-Policy', SecurityHeaders::CSP);
        // APP_ENV=test: cookie только с Secure, и браузеру сказано не ходить по http
        $res->assertHeader('Strict-Transport-Security', 'max-age=31536000');
    }
}

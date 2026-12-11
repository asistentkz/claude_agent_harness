<?php

namespace Tests\E2E;

use PHPUnit\Framework\TestCase;

/** Сквозные тесты против запущенного продукта: адрес — в E2E_BASE_URL (run.mjs test --e2e). */
final class HealthTest extends TestCase
{
    public function test_healthz_answers_200(): void
    {
        $base = getenv('E2E_BASE_URL');
        if (! is_string($base) || $base === '') {
            $this->markTestSkipped('E2E_BASE_URL is not set');
        }
        $body = @file_get_contents(rtrim($base, '/').'/healthz');
        $this->assertNotFalse($body, 'нет ответа от '.$base);
        $this->assertStringContainsString(' 200', http_get_last_response_headers()[0] ?? '');
        $this->assertSame(['status' => 'ok'], json_decode($body, true));
    }
}

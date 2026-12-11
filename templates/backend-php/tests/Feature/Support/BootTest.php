<?php

namespace Tests\Feature\Support;

use PHPUnit\Framework\TestCase;

/** Строгий конфиг до старта Laravel: служебная команда с неверным APP_ENV — код 2 и имя переменной. */
final class BootTest extends TestCase
{
    public function test_artisan_refuses_bad_app_env_with_code_2(): void
    {
        $env = getenv();
        $env['APP_ENV'] = 'staging';
        $env['NO_DATABASE'] = 'true';
        unset($env['DATABASE_URL']);
        $proc = proc_open([PHP_BINARY, 'artisan', 'migrate:status'], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, dirname(__DIR__, 3), $env);
        $this->assertIsResource($proc);
        $out = stream_get_contents($pipes[1]).stream_get_contents($pipes[2]);
        $code = proc_close($proc);
        $this->assertSame(2, $code, (string) $out);
        $this->assertStringContainsString('APP_ENV', (string) $out);
    }
}

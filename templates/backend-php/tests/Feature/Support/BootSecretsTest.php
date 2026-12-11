<?php

namespace Tests\Feature\Support;

use App\Support\Boot;
use Illuminate\Support\Env;
use Tests\TestCase;

/** Секреты — в окружении процесса и $_ENV (их видит env() Laravel), но не в $_SERVER: оттуда их копирует Request. */
final class BootSecretsTest extends TestCase
{
    public function test_secrets_stay_out_of_server_array_but_reach_laravel(): void
    {
        $key = 'base64:'.base64_encode(random_bytes(32));
        $url = 'postgres://app@localhost:5432/app?sslmode=disable';
        unset($_SERVER['APP_KEY'], $_SERVER['DATABASE_URL'], $_SERVER['AH_TEST_EXTRA']);
        $env = ['APP_ENV' => 'test', 'APP_KEY' => $key, 'DATABASE_URL' => $url];
        Boot::apply(fn (string $k): string => $env[$k] ?? '', ['AH_TEST_EXTRA' => 'из файла']);
        foreach (['APP_KEY' => $key, 'DATABASE_URL' => $url, 'AH_TEST_EXTRA' => 'из файла'] as $name => $value) {
            $this->assertArrayNotHasKey($name, $_SERVER, $name);
            $this->assertSame($value, $_ENV[$name]);
            $this->assertSame($value, getenv($name));
            $this->assertSame($value, Env::get($name), "env() Laravel видит {$name}");
        }
        $this->assertSame('testing', $_SERVER['APP_ENV'], 'несекретное — как прежде, и в $_SERVER');
        putenv('AH_TEST_EXTRA');
        unset($_ENV['AH_TEST_EXTRA']);
    }
}

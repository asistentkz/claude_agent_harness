<?php

namespace Tests\Unit\Support;

use App\Support\ConfigError;
use App\Support\Settings;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class SettingsTest extends TestCase
{
    private const KEY = 'base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

    /**
     * @param  array<string, string>  $env
     */
    private static function load(array $env): Settings
    {
        return Settings::load(fn (string $k): string => $env[$k] ?? '');
    }

    public function test_dev_with_database(): void
    {
        $s = self::load(['APP_ENV' => 'dev', 'DATABASE_URL' => 'postgres://app@localhost/app', 'APP_KEY' => self::KEY]);
        $this->assertSame('dev', $s->stage);
        $this->assertSame('local', $s->laravelEnv());
        $this->assertSame('http://localhost:8080', $s->publicUrl);
        $this->assertFalse($s->secureCookies());
        $this->assertTrue($s->downMigrationAllowed());
        $this->assertSame(Settings::DEFAULT_TRUSTED_PROXIES, $s->trustedProxies);
    }

    public function test_prod_without_database_is_secure_and_refuses_down(): void
    {
        $s = self::load(['APP_ENV' => 'PROD', 'NO_DATABASE' => 'true', 'PUBLIC_URL' => 'https://App.Example.com/']);
        $this->assertSame('production', $s->laravelEnv());
        $this->assertSame('https://app.example.com', $s->publicUrl);
        $this->assertTrue($s->secureCookies());
        $this->assertFalse($s->downMigrationAllowed());
    }

    /**
     * @return array<string, array{array<string, string>, string}>
     */
    public static function refusals(): array
    {
        return [
            'no APP_ENV' => [['NO_DATABASE' => 'true'], 'APP_ENV is not set'],
            'bad APP_ENV' => [['APP_ENV' => 'staging', 'NO_DATABASE' => 'true'], 'APP_ENV: want dev, test or prod'],
            'no database' => [['APP_ENV' => 'dev'], 'DATABASE_URL is not set'],
            'both' => [['APP_ENV' => 'dev', 'NO_DATABASE' => '1', 'DATABASE_URL' => 'postgres://x@localhost/x'], 'pick one'],
            'bad NO_DATABASE' => [['APP_ENV' => 'dev', 'NO_DATABASE' => 'yes'], 'NO_DATABASE: want true or false'],
            'no APP_KEY with database' => [['APP_ENV' => 'dev', 'DATABASE_URL' => 'postgres://x@localhost/x'], 'APP_KEY is not set'],
            'short APP_KEY' => [['APP_ENV' => 'dev', 'NO_DATABASE' => 'true', 'APP_KEY' => 'base64:c2hvcnQ='], 'APP_KEY: want base64:'],
            'PUBLIC_URL with path' => [['APP_ENV' => 'dev', 'NO_DATABASE' => 'true', 'PUBLIC_URL' => 'https://a.example.com/app'], 'scheme and host only'],
            'PUBLIC_URL without scheme' => [['APP_ENV' => 'dev', 'NO_DATABASE' => 'true', 'PUBLIC_URL' => 'a.example.com'], 'PUBLIC_URL: want http'],
            'bad proxy' => [['APP_ENV' => 'dev', 'NO_DATABASE' => 'true', 'TRUSTED_PROXIES' => '192.0.2.1'], 'is not a CIDR'],
        ];
    }

    /**
     * @param  array<string, string>  $env
     */
    #[DataProvider('refusals')]
    public function test_refusals(array $env, string $want): void
    {
        try {
            self::load($env);
            $this->fail('ждали отказ: '.$want);
        } catch (ConfigError $e) {
            $this->assertStringContainsString($want, $e->getMessage());
        }
    }

    public function test_secret_value_never_in_the_message(): void
    {
        try {
            self::load(['APP_ENV' => 'dev', 'NO_DATABASE' => 'true', 'APP_KEY' => 'base64:sekret-value-xyz']);
            $this->fail('ждали отказ');
        } catch (ConfigError $e) {
            $this->assertStringNotContainsString('sekret-value-xyz', $e->getMessage());
        }
    }
}

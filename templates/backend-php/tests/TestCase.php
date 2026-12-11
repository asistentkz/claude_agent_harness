<?php

namespace Tests;

use App\Support\Boot;
use App\Support\Secrets;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Testing\TestCase as BaseTestCase;

/**
 * Приложение для тестов собирается из явных значений, без .env: тесты не трогают базу разработки.
 * Тест с базой ($database = true) идёт на TEST_DATABASE_URL; без неё — пропуск с сообщением
 * ровно «TEST_DATABASE_URL is not set» (по нему ah-check видит, что тесты с базой не шли).
 */
abstract class TestCase extends BaseTestCase
{
    public const NO_TEST_DB = 'TEST_DATABASE_URL is not set';

    protected bool $database = false;

    private static ?string $key = null;

    public static function databaseUrl(): string
    {
        $url = getenv('TEST_DATABASE_URL');

        return is_string($url) ? trim($url) : '';
    }

    protected function setUp(): void
    {
        if ($this->database && self::databaseUrl() === '') {
            $this->markTestSkipped(self::NO_TEST_DB);
        }
        parent::setUp();
    }

    protected function tearDown(): void
    {
        Secrets::useDir(null);
        parent::tearDown();
    }

    public function createApplication(): Application
    {
        self::$key ??= 'base64:'.base64_encode(random_bytes(32));
        $env = ['APP_ENV' => 'test', 'APP_KEY' => self::$key, 'PUBLIC_URL' => 'http://localhost:8080'];
        if ($this->database) {
            $env['DATABASE_URL'] = self::databaseUrl();
        } else {
            $env['NO_DATABASE'] = 'true';
        }
        Boot::apply(fn (string $k): string => $env[$k] ?? '');

        /** @var Application $app */
        $app = require __DIR__.'/../bootstrap/app.php';
        // storage/ теста — во временном каталоге, до загрузки: лимитер и файловый кеш создаются уже
        // при загрузке (AppServiceProvider), и правка настроек после неё их бы не перенесла
        $storage = sys_get_temp_dir().DIRECTORY_SEPARATOR.'ah-test-storage';
        foreach (['framework/views', 'framework/cache/data', 'logs'] as $sub) {
            if (! is_dir($storage.'/'.$sub)) {
                mkdir($storage.'/'.$sub, 0777, true);
            }
        }
        $app->useStoragePath($storage);
        $app->make(Kernel::class)->bootstrap();
        $app['config']->set('cache.default', 'array');
        $app['config']->set('logging.default', 'null');

        return $app;
    }

    /** Отдельный каталог секретов: команды не пишут в настоящий ../secrets. */
    protected function secretsDir(): string
    {
        $dir = sys_get_temp_dir().DIRECTORY_SEPARATOR.'ah-secrets-'.bin2hex(random_bytes(6));
        Secrets::useDir($dir);

        return $dir;
    }
}

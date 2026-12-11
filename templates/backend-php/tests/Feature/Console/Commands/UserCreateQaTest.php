<?php

namespace Tests\Feature\Console\Commands;

use App\Auth\LoginService;
use Tests\DatabaseTestCase;

final class UserCreateQaTest extends DatabaseTestCase
{
    public function test_creates_then_refreshes_the_password(): void
    {
        $dir = $this->secretsDir();
        $file = $dir.DIRECTORY_SEPARATOR.'qa-user.json';
        // строка подключения CI может указывать на сервис по имени — здесь проверяется сама запись
        $this->command('user:create-qa', ['--allow-remote-db' => true])->expectsOutputToContain('qa-user.json')->assertExitCode(0);
        $first = json_decode((string) file_get_contents($file), true);
        $this->assertIsArray($first);
        $this->assertSame('qa-user', $first['login']);
        $this->command('user:create-qa', ['--allow-remote-db' => true])->assertExitCode(0);
        $second = json_decode((string) file_get_contents($file), true);
        $this->assertIsArray($second);
        $this->assertNotSame($first['password'], $second['password']);
        $this->assertNotNull(app(LoginService::class)->attempt('qa-user', (string) $second['password'], '127.0.0.1')->user);
    }

    public function test_refused_in_prod(): void
    {
        $this->secretsDir();
        config(['app.stage' => 'prod']);
        $this->command('user:create-qa', ['--allow-remote-db' => true])->assertExitCode(1);
    }

    public function test_refused_for_a_remote_database(): void
    {
        $this->secretsDir();
        config(['database.connections.pgsql.url' => 'postgres://app@db.example.com/app']);
        $this->command('user:create-qa')->assertExitCode(2);
    }
}

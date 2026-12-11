<?php

namespace Tests;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\PendingCommand;

/** Тест с базой: схема — миграциями, каждый тест в своей транзакции. */
abstract class DatabaseTestCase extends TestCase
{
    use RefreshDatabase;

    protected bool $database = true;

    /**
     * Служебная команда с проверками вывода и кода выхода.
     *
     * @param  array<string, mixed>  $params
     */
    protected function command(string $name, array $params = []): PendingCommand
    {
        $cmd = $this->artisan($name, $params);
        $this->assertInstanceOf(PendingCommand::class, $cmd);

        return $cmd;
    }
}

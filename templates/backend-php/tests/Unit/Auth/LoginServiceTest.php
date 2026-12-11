<?php

namespace Tests\Unit\Auth;

use App\Auth\LoginService;
use PHPUnit\Framework\TestCase;

/** Хеш-заглушка — с параметрами config/hashing.php: иначе «нет такого логина» отвечал бы быстрее. */
final class LoginServiceTest extends TestCase
{
    public function test_dummy_hash_matches_the_hashing_config(): void
    {
        /** @var array{driver: string, argon: array{memory: int, threads: int, time: int}} $config */
        $config = require dirname(__DIR__, 3).'/config/hashing.php';
        $this->assertSame('argon2id', $config['driver']);
        $this->assertSame('argon2id', password_get_info(LoginService::DUMMY_HASH)['algoName']);
        $this->assertFalse(password_needs_rehash(LoginService::DUMMY_HASH, PASSWORD_ARGON2ID, [
            'memory_cost' => $config['argon']['memory'],
            'time_cost' => $config['argon']['time'],
            'threads' => $config['argon']['threads'],
        ]), 'параметры хеширования изменились — пересоздай DUMMY_HASH');
        $this->assertFalse(password_verify('', LoginService::DUMMY_HASH));
    }
}

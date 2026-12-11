<?php

namespace Tests\Feature;

use App\Auth\LoginService;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/** Настройки, которые закрывают ошибку: проверяются как поведение, а не как текст файла. */
final class ConfigTest extends TestCase
{
    public function test_session_and_cache_do_not_restore_php_objects(): void
    {
        $this->assertSame('json', config('session.serialization'));
        $this->assertFalse(config('cache.serializable_classes'));
    }

    public function test_dummy_hash_needs_no_rehash(): void
    {
        $this->assertFalse(Hash::needsRehash(LoginService::DUMMY_HASH));
    }
}

<?php

namespace Tests\Unit\Auth;

use App\Auth\Tokens;
use PHPUnit\Framework\TestCase;

final class TokensTest extends TestCase
{
    public function test_random_is_url_safe_and_long(): void
    {
        $a = Tokens::random();
        $this->assertMatchesRegularExpression('/^[A-Za-z0-9_-]{43}$/', $a);
        $this->assertNotSame($a, Tokens::random());
    }

    public function test_stored_form_is_sha256(): void
    {
        $this->assertSame(hash('sha256', 'abc'), Tokens::hash('abc'));
        $this->assertSame(64, strlen(Tokens::hash(Tokens::random())));
    }

    public function test_ttl(): void
    {
        $this->assertSame(7 * 24 * 3600, Tokens::TTL[Tokens::INVITE]);
        $this->assertSame(3600, Tokens::TTL[Tokens::RESET]);
    }
}

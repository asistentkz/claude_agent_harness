<?php

namespace Tests\Unit\Auth;

use App\Auth\PasswordRules;
use PHPUnit\Framework\TestCase;

final class PasswordRulesTest extends TestCase
{
    public function test_length_common_and_login(): void
    {
        $this->assertNull(PasswordRules::check('anna', 'Zelenyy-Kaktus-Na-Okne-7'));
        $this->assertSame('must be 12 to 128 characters', PasswordRules::check('anna', '123'));
        $this->assertSame('must be 12 to 128 characters', PasswordRules::check('anna', str_repeat('ab', 65)));
        $this->assertSame('too common', PasswordRules::check('anna', 'Password1234'));
        $this->assertSame('too common', PasswordRules::check('anna', 'жжжжжжжжжжжжжж'));
        $this->assertSame('equals the login', PasswordRules::check('long-login-name', ' Long-Login-Name '));
    }

    public function test_length_counts_characters_not_bytes(): void
    {
        $this->assertNull(PasswordRules::check('anna', 'кактус-на-окне'));
    }
}

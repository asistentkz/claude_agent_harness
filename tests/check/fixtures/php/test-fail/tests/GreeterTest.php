<?php

namespace Tests;

use App\Greeter;
use PHPUnit\Framework\TestCase;

final class GreeterTest extends TestCase
{
    public function test_greets_by_name(): void
    {
        $this->assertSame('Здравствуйте, Анна!', (new Greeter)->greet('Анна'));
    }
}

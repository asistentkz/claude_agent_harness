<?php

namespace Tests\Unit\Support;

use App\Support\Form;
use Illuminate\Http\Request;
use PHPUnit\Framework\TestCase;

final class FormTest extends TestCase
{
    public function test_array_or_missing_field_is_an_empty_string(): void
    {
        $request = Request::create('/login', 'POST', ['login' => ['anna'], 'password' => 'Zelenyy-Kaktus-Na-Okne-7', 'n' => 5]);
        $this->assertSame('', Form::text($request, 'login'), 'login[]=… не роняет запрос');
        $this->assertSame('Zelenyy-Kaktus-Na-Okne-7', Form::text($request, 'password'));
        $this->assertSame('', Form::text($request, 'n'));
        $this->assertSame('', Form::text($request, 'missing'));
    }
}

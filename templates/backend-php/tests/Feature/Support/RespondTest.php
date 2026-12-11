<?php

namespace Tests\Feature\Support;

use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Route;
use Illuminate\Validation\ValidationException;
use Tests\TestCase;

final class RespondTest extends TestCase
{
    public function test_ready_response_from_exception_goes_as_is(): void
    {
        // new Response, не response(): фабрика ответов без базы подняла бы сессию
        Route::get('/_test/ready', fn () => throw new HttpResponseException(new Response('готово', 418, ['X-Test' => '1'])));
        $this->get('/_test/ready')->assertStatus(418)->assertSee('готово')->assertHeader('X-Test', '1');
    }

    public function test_validation_error_is_422_in_the_common_format(): void
    {
        Route::post('/_test/validate', fn () => throw ValidationException::withMessages(['login' => 'login is required']));
        $res = $this->postJson('/_test/validate')->assertStatus(422);
        $res->assertJson(['error' => 'invalid']);
        $res->assertJsonStructure(['error', 'message', 'request_id']);
        $this->assertSame($res->headers->get('X-Request-Id'), $res->json('request_id'));
        $this->assertArrayNotHasKey('errors', (array) $res->json(), 'формат один на весь API');
    }

    public function test_validation_error_in_browser_is_the_error_page(): void
    {
        Route::post('/_test/validate', fn () => throw ValidationException::withMessages(['login' => 'login is required']));
        $this->post('/_test/validate')->assertStatus(422)->assertSee('data-qa="screen_error"', false);
    }
}

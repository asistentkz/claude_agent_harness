<?php

namespace Tests\Feature;

use Tests\TestCase;

/** Без базы входа нет: /login и главная — 404 в общем формате ошибки. */
final class RoutesWithoutDatabaseTest extends TestCase
{
    public function test_login_is_404_json_for_api_clients(): void
    {
        $res = $this->getJson('/login')->assertNotFound();
        $res->assertJsonStructure(['error', 'request_id']);
        $res->assertJson(['error' => 'not_found']);
        $this->assertSame($res->headers->get('X-Request-Id'), $res->json('request_id'));
    }

    public function test_browser_gets_the_error_page(): void
    {
        $res = $this->get('/')->assertNotFound();
        $res->assertSee('data-qa="screen_error"', false);
        $res->assertSee((string) $res->headers->get('X-Request-Id'), false);
    }
}

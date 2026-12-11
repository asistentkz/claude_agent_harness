<?php

namespace Tests\Feature\Http\Controllers;

use App\Support\Faults;
use RuntimeException;
use Tests\TestCase;

final class InternalControllerTest extends TestCase
{
    public function test_ready_from_loopback(): void
    {
        $this->get('/internal/readyz')->assertOk()->assertJson(['status' => 'ok']);
    }

    public function test_forwarded_or_remote_gets_404(): void
    {
        $this->get('/internal/readyz', ['X-Forwarded-For' => '203.0.113.7'])->assertNotFound();
        $this->get('/internal/metrics', ['Forwarded' => 'for=203.0.113.7'])->assertNotFound();
        $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.7'])->get('/internal/readyz')->assertNotFound();
    }

    public function test_service_paths_are_not_on_the_public_root(): void
    {
        $this->get('/readyz')->assertNotFound();
        $this->get('/metrics')->assertNotFound();
    }

    public function test_metrics_count_faults(): void
    {
        Faults::report(new RuntimeException('проверка'), 'test_class');
        $res = $this->get('/internal/metrics')->assertOk();
        $this->assertStringContainsString('# TYPE app_faults_total counter', (string) $res->getContent());
        $this->assertMatchesRegularExpression('/app_faults_total\{class="test_class"\} \d+/', (string) $res->getContent());
    }
}

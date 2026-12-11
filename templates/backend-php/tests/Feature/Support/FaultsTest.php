<?php

namespace Tests\Feature\Support;

use App\Support\Faults;
use Illuminate\Contracts\Cache\LockProvider;
use Tests\TestCase;

final class FaultsTest extends TestCase
{
    public function test_counter_adds_under_a_lock(): void
    {
        $class = 'test_'.bin2hex(random_bytes(4));
        Faults::count($class);
        Faults::count($class);
        $this->assertStringContainsString("app_faults_total{class=\"{$class}\"} 2\n", Faults::metrics());
        $locks = cache()->store('file')->getStore();
        $this->assertInstanceOf(LockProvider::class, $locks);
        $lock = $locks->lock('metrics:faults:lock', 1);
        $this->assertTrue($lock->get(), 'замок отпущен');
        $lock->release();
    }
}

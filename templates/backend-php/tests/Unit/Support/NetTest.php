<?php

namespace Tests\Unit\Support;

use App\Support\Net;
use PHPUnit\Framework\TestCase;

final class NetTest extends TestCase
{
    public function test_cidr(): void
    {
        $this->assertTrue(Net::isCidr('127.0.0.1/32'));
        $this->assertTrue(Net::isCidr('::1/128'));
        $this->assertFalse(Net::isCidr('192.0.2.1'));
        $this->assertFalse(Net::isCidr('192.0.2.1/33'));
        $this->assertFalse(Net::isCidr('nope/8'));
    }

    public function test_loopback(): void
    {
        $this->assertTrue(Net::isLoopbackIp('127.0.0.1'));
        $this->assertTrue(Net::isLoopbackIp('127.8.9.10'));
        $this->assertTrue(Net::isLoopbackIp('::1'));
        $this->assertTrue(Net::isLoopbackIp('::ffff:127.0.0.1'));
        $this->assertFalse(Net::isLoopbackIp('203.0.113.7'));
        $this->assertFalse(Net::isLoopbackIp('::ffff:203.0.113.7'));
        $this->assertFalse(Net::isLoopbackIp(''));
        $this->assertFalse(Net::isLoopbackIp(null));
    }

    public function test_local_database_host(): void
    {
        foreach (['localhost', 'LOCALHOST', '127.0.0.1', '[::1]', '/var/run/postgresql', ''] as $h) {
            $this->assertTrue(Net::isLocalHost($h), $h);
        }
        $this->assertFalse(Net::isLocalHost('db.example.com'));
        $this->assertFalse(Net::isLocalHost('198.51.100.3'));
    }

    public function test_attempt_key_takes_ipv6_by_64(): void
    {
        $this->assertSame('203.0.113.7', Net::attemptKey('203.0.113.7'));
        $this->assertSame('203.0.113.7', Net::attemptKey('::ffff:203.0.113.7'));
        $this->assertSame('2001:db8:1:2::/64', Net::attemptKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'));
        $this->assertSame('not-an-ip', Net::attemptKey('not-an-ip'));
    }

    public function test_untrusted_private_peer(): void
    {
        $trusted = ['127.0.0.1/32', '::1/128'];
        // частный адрес вне доверенных — прокси за мостом Docker, не записанный в TRUSTED_PROXIES
        $this->assertTrue(Net::isUntrustedPrivatePeer('fd00::5', $trusted));
        $this->assertFalse(Net::isUntrustedPrivatePeer('fd00::5', [...$trusted, 'fd00::5/128']));
        $this->assertFalse(Net::isUntrustedPrivatePeer('203.0.113.7', $trusted), 'внешний адрес — обычный клиент');
        $this->assertFalse(Net::isUntrustedPrivatePeer('127.0.0.1', $trusted));
        $this->assertFalse(Net::isUntrustedPrivatePeer('::1', []));
        $this->assertFalse(Net::isUntrustedPrivatePeer('not-an-ip', $trusted));
    }

    public function test_mask_ip(): void
    {
        $this->assertSame('203.0.113.0/24', Net::maskIp('203.0.113.7'));
        $this->assertSame('2001:db8:1::/48', Net::maskIp('2001:db8:1:2::5'));
        $this->assertSame('invalid', Net::maskIp('x'));
    }
}

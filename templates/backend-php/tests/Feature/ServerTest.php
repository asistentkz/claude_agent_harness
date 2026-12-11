<?php

namespace Tests\Feature;

use PHPUnit\Framework\TestCase;

/** server.php под php -S: статика с заголовками безопасности, \0 в пути — 400 без трассы. */
final class ServerTest extends TestCase
{
    /** @var resource|null */
    private static $proc = null;

    private static int $port = 0;

    public static function setUpBeforeClass(): void
    {
        $probe = stream_socket_server('tcp://127.0.0.1:0');
        self::assertIsResource($probe);
        self::$port = (int) substr((string) strrchr((string) stream_socket_get_name($probe, false), ':'), 1);
        fclose($probe);
        $null = PHP_OS_FAMILY === 'Windows' ? 'NUL' : '/dev/null';
        $proc = proc_open([PHP_BINARY, '-S', '127.0.0.1:'.self::$port, '-t', 'public', 'server.php'], [1 => ['file', $null, 'w'], 2 => ['file', $null, 'w']], $pipes, dirname(__DIR__, 2));
        self::assertIsResource($proc);
        self::$proc = $proc;
        for ($i = 0; $i < 50; $i++) {
            $sock = @fsockopen('127.0.0.1', self::$port, $errno, $errstr, 0.1);
            if ($sock !== false) {
                fclose($sock);

                return;
            }
            usleep(100_000);
        }
        self::fail('php -S не поднялся');
    }

    public static function tearDownAfterClass(): void
    {
        if (self::$proc !== null) {
            proc_terminate(self::$proc);
            proc_close(self::$proc);
        }
    }

    /** @return array{0: int, 1: array<string, string>, 2: string} */
    private function get(string $path): array
    {
        $sock = fsockopen('127.0.0.1', self::$port, $errno, $errstr, 5);
        $this->assertIsResource($sock);
        fwrite($sock, "GET {$path} HTTP/1.0\r\nHost: localhost\r\n\r\n");
        $raw = (string) stream_get_contents($sock);
        fclose($sock);
        [$head, $body] = explode("\r\n\r\n", $raw, 2) + [1 => ''];
        $lines = explode("\r\n", $head);
        $status = (int) explode(' ', (string) array_shift($lines))[1];
        $headers = [];
        foreach ($lines as $l) {
            [$k, $v] = explode(':', $l, 2) + [1 => ''];
            $headers[strtolower(trim($k))] = trim($v);
        }

        return [$status, $headers, $body];
    }

    public function test_static_file_has_security_headers(): void
    {
        [$status, $h, $body] = $this->get('/static/app.css');
        $this->assertSame(200, $status);
        $this->assertStringStartsWith('text/css', $h['content-type'] ?? '');
        $this->assertSame('nosniff', $h['x-content-type-options'] ?? null);
        $this->assertSame('DENY', $h['x-frame-options'] ?? null);
        $this->assertStringContainsString("frame-ancestors 'none'", $h['content-security-policy'] ?? '');
        $this->assertArrayNotHasKey('x-powered-by', $h);
        $this->assertSame(file_get_contents(dirname(__DIR__, 2).'/public/static/app.css'), $body);
    }

    public function test_nul_in_path_is_400_without_details(): void
    {
        [$status, $h, $body] = $this->get('/static/app.css%00.php');
        $this->assertSame(400, $status);
        $this->assertSame('nosniff', $h['x-content-type-options'] ?? null);
        $this->assertStringContainsString('"error":"bad_request"', $body);
        $this->assertStringNotContainsString('server.php', $body);
    }
}

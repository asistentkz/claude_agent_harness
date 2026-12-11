<?php

namespace Tests\Unit\Support;

use App\Support\Secrets;
use PHPUnit\Framework\TestCase;

/** Каталог секретов закрыт от всех, кроме владельца, — и созданный раньше, и файл, что уже лежал. */
final class SecretsTest extends TestCase
{
    private string $dir;

    protected function setUp(): void
    {
        $this->dir = sys_get_temp_dir().DIRECTORY_SEPARATOR.'ah-secrets-'.bin2hex(random_bytes(6));
        Secrets::useDir($this->dir);
    }

    protected function tearDown(): void
    {
        Secrets::useDir(null);
        foreach (glob($this->dir.DIRECTORY_SEPARATOR.'*') ?: [] as $f) {
            @unlink($f);
        }
        @rmdir($this->dir);
    }

    public function test_icacls_arguments_go_without_a_shell(): void
    {
        $this->assertSame(
            ['icacls', 'C:\\p\\secrets', '/inheritance:r', '/grant:r', 'HOST\\anna:(OI)(CI)F'],
            Secrets::icaclsArgs('C:\\p\\secrets', 'HOST\\anna'),
        );
    }

    public function test_existing_folder_and_file_are_narrowed_on_posix(): void
    {
        if (PHP_OS_FAMILY === 'Windows') {
            $this->markTestSkipped('права POSIX — не на Windows (там ACL, см. соседний тест)');
        }
        mkdir($this->dir, 0755);
        file_put_contents($this->dir.'/qa-user.json', '{}');
        chmod($this->dir.'/qa-user.json', 0644);
        $path = Secrets::write('qa-user.json', '{"login":"qa-user"}');
        clearstatcache();
        $this->assertSame(0700, fileperms($this->dir) & 0777);
        $this->assertSame(0600, fileperms($path) & 0777);
    }

    public function test_folder_acl_is_owner_only_on_windows(): void
    {
        if (PHP_OS_FAMILY !== 'Windows') {
            $this->markTestSkipped('ACL — только на Windows');
        }
        mkdir($this->dir);
        $path = Secrets::write('first-admin.txt', "link\n");
        $acl = (string) shell_exec('icacls '.escapeshellarg($this->dir));
        $this->assertStringNotContainsString('(I)', $acl, "наследуемых прав не осталось:\n{$acl}");
        $this->assertStringContainsString((string) getenv('USERNAME'), $acl);
        $this->assertSame("link\n", file_get_contents($path));
    }
}

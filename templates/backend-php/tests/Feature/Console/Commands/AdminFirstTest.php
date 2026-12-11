<?php

namespace Tests\Feature\Console\Commands;

use Tests\DatabaseTestCase;

final class AdminFirstTest extends DatabaseTestCase
{
    public function test_link_goes_to_a_file_and_only_the_path_to_the_console(): void
    {
        $dir = $this->secretsDir();
        $this->command('admin:first', ['--login' => 'boss'])
            ->expectsOutputToContain('first-admin.txt')
            ->doesntExpectOutputToContain('/invite/')
            ->assertExitCode(0);
        $link = trim((string) file_get_contents($dir.DIRECTORY_SEPARATOR.'first-admin.txt'));
        $this->assertMatchesRegularExpression('#^http://localhost:8080/invite/[A-Za-z0-9_-]{43}$#', $link);
        if (DIRECTORY_SEPARATOR === '/') {
            $this->assertSame('0600', substr(sprintf('%o', fileperms($dir.'/first-admin.txt')), -4));
        }
        $this->command('admin:first', ['--login' => 'second'])->assertExitCode(1);
    }

    public function test_login_is_required(): void
    {
        $this->command('admin:first')->assertExitCode(2);
    }
}

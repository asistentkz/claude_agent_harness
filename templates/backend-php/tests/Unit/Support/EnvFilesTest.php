<?php

namespace Tests\Unit\Support;

use App\Support\ConfigError;
use App\Support\EnvFiles;
use PHPUnit\Framework\TestCase;

final class EnvFilesTest extends TestCase
{
    public function test_parse_quotes_export_comments_and_bom(): void
    {
        $vals = EnvFiles::parse("\xEF\xBB\xBFAPP_ENV=dev\r\n# комментарий\n\nexport PUBLIC_URL=\"http://localhost:8080\"\nNAME='два слова'\nEMPTY=\n", '.env');
        $this->assertSame(['APP_ENV' => 'dev', 'PUBLIC_URL' => 'http://localhost:8080', 'NAME' => 'два слова', 'EMPTY' => ''], $vals);
    }

    public function test_bad_line_names_the_place_not_the_value(): void
    {
        try {
            EnvFiles::parse("APP_ENV=dev\nsekret-without-key\n", 'backend/.env');
            $this->fail('ждали отказ');
        } catch (ConfigError $e) {
            $this->assertSame('backend/.env:2: want KEY=value', $e->getMessage());
        }
    }

    public function test_earlier_file_wins_and_empty_counts_as_missing(): void
    {
        $dir = sys_get_temp_dir().DIRECTORY_SEPARATOR.'ah-env-'.bin2hex(random_bytes(4));
        mkdir($dir);
        file_put_contents($dir.'/a.env', "APP_ENV=dev\nPUBLIC_URL=\n");
        file_put_contents($dir.'/b.env', "APP_ENV=prod\nPUBLIC_URL=http://x.example.org\n");
        try {
            $vals = EnvFiles::read([$dir.'/a.env', $dir.'/b.env', $dir.'/missing.env']);
            $this->assertSame('dev', $vals['APP_ENV']);
            $this->assertSame('http://x.example.org', $vals['PUBLIC_URL']);
        } finally {
            array_map('unlink', glob($dir.'/*') ?: []);
            rmdir($dir);
        }
    }
}

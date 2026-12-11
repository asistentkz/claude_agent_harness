<?php

namespace App\Support;

use RuntimeException;

/**
 * Секреты служебных команд (ссылки, пароли) — только в файлы ../secrets/: каталог и файлы
 * доступны одному владельцу (POSIX 0700/0600, Windows — ACL без наследования), в консоль идёт путь.
 * Каталог закрыт git и агенту.
 */
final class Secrets
{
    private static ?string $dir = null;

    public static function dir(): string
    {
        return self::$dir ?? base_path('../secrets');
    }

    /** Другой каталог (тесты); null — снова ../secrets. */
    public static function useDir(?string $dir): void
    {
        self::$dir = $dir;
    }

    /** Каталог секретов есть и закрыт от всех, кроме владельца, даже если был создан раньше; → путь. */
    public static function ensureDir(): string
    {
        $dir = self::dir();
        if (! is_dir($dir) && ! mkdir($dir, 0700, true) && ! is_dir($dir)) {
            throw new RuntimeException("cannot create {$dir}");
        }
        if (PHP_OS_FAMILY === 'Windows') {
            self::ownerOnlyWindows($dir);
        } else {
            chmod($dir, 0700);
        }

        return $dir;
    }

    /** Заменяет файл name, читать может только владелец; → путь. */
    public static function write(string $name, string $data): string
    {
        $path = self::ensureDir().DIRECTORY_SEPARATOR.$name;
        $old = umask(0077);
        try {
            if (file_put_contents($path, $data, LOCK_EX) === false) {
                throw new RuntimeException("cannot write {$path}");
            }
        } finally {
            umask($old);
        }
        // у существующего файла права не меняются при записи — сужаем явно
        // (на Windows файл наследует ACL каталога, суженную выше)
        chmod($path, 0600);

        return $path;
    }

    /**
     * Аргументы icacls: убрать наследуемые права и оставить полный доступ одному пользователю.
     *
     * @return list<string>
     */
    public static function icaclsArgs(string $dir, string $user): array
    {
        return ['icacls', $dir, '/inheritance:r', '/grant:r', $user.':(OI)(CI)F'];
    }

    /** Текущий пользователь Windows: ДОМЕН\имя, если домен известен. */
    public static function windowsUser(): string
    {
        $user = (string) getenv('USERNAME');
        $domain = (string) getenv('USERDOMAIN');
        if ($user === '') {
            throw new RuntimeException('cannot restrict the secrets folder: USERNAME is not set');
        }

        return $domain !== '' ? $domain.'\\'.$user : $user;
    }

    private static function ownerOnlyWindows(string $dir): void
    {
        // массив аргументов — без оболочки: путь и имя не разбираются как команда
        $proc = proc_open(self::icaclsArgs($dir, self::windowsUser()), [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        if (! is_resource($proc)) {
            throw new RuntimeException("cannot restrict {$dir}: icacls did not start");
        }
        $out = stream_get_contents($pipes[1]).stream_get_contents($pipes[2]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        if (proc_close($proc) !== 0) {
            throw new RuntimeException("cannot restrict {$dir}: icacls failed: ".trim((string) $out));
        }
    }
}

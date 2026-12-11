<?php

namespace App\Support;

/**
 * Файлы .env: что есть в окружении процесса, то и побеждает — на сервере переменные приходят
 * из unit-файла или контейнера, и забытый .env их не перекрывает. Из файлов раньше идёт backend/.env,
 * затем корневой ../.env (его пишет init-env); пустое значение считается отсутствующим.
 */
final class EnvFiles
{
    /**
     * @param  list<string>  $paths
     * @return array<string, string>
     *
     * @throws ConfigError
     */
    public static function read(array $paths): array
    {
        $out = [];
        foreach ($paths as $path) {
            if (! is_file($path)) {
                continue;
            }
            foreach (self::parse((string) file_get_contents($path), $path) as $k => $v) {
                if ($v !== '' && ! isset($out[$k])) {
                    $out[$k] = $v;
                }
            }
        }

        return $out;
    }

    /**
     * @return array<string, string>
     *
     * @throws ConfigError
     */
    public static function parse(string $text, string $where): array
    {
        // метка порядка байтов из редактора Windows спрятала бы первый ключ
        $text = preg_replace('/^\xEF\xBB\xBF/', '', $text) ?? $text;
        $vals = [];
        foreach (preg_split('/\r?\n/', $text) ?: [] as $i => $line) {
            $line = trim($line);
            if ($line === '' || str_starts_with($line, '#')) {
                continue;
            }
            if (str_starts_with($line, 'export ')) {
                $line = substr($line, 7);
            }
            $at = strpos($line, '=');
            if ($at === false) {
                // строку не печатаем: в ней может быть секрет
                throw new ConfigError(sprintf('%s:%d: want KEY=value', $where, $i + 1));
            }
            $v = trim(substr($line, $at + 1));
            if (strlen($v) >= 2 && ($v[0] === '"' || $v[0] === "'") && $v[strlen($v) - 1] === $v[0]) {
                $v = substr($v, 1, -1);
            }
            $vals[trim(substr($line, 0, $at))] = $v;
        }

        return $vals;
    }
}

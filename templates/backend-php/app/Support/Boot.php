<?php

namespace App\Support;

/**
 * Окружение до старта Laravel (bootstrap/env.php): файлы .env, строгий конфиг, перевод APP_ENV
 * dev/test/prod в имена Laravel (local/testing/production). Исходное значение — в APP_STAGE.
 */
final class Boot
{
    private static ?Settings $settings = null;

    /**
     * Сети прокси последних применённых настроек (по умолчанию — loopback).
     *
     * @return list<string>
     */
    public static function trustedProxies(): array
    {
        return self::$settings === null ? Settings::DEFAULT_TRUSTED_PROXIES : self::$settings->trustedProxies;
    }

    public static function environment(string $base, bool $cli): void
    {
        // трасса исключения без аргументов функций: в них бывают пароли и токены
        ini_set('zend.exception_ignore_args', '1');
        try {
            $files = EnvFiles::read([$base.'/.env', $base.'/../.env']);
            self::apply(fn (string $k): string => self::fromProcess($k) !== '' ? self::fromProcess($k) : ($files[$k] ?? ''), $files);
        } catch (ConfigError $e) {
            self::refuse($e->getMessage(), $cli);
        }
    }

    /**
     * Проверяет настройки и кладёт их в окружение процесса, откуда их читает config/*.php.
     *
     * @param  callable(string): string  $getenv
     * @param  array<string, string>  $extra  прочие значения из файлов (чего нет в окружении процесса)
     *
     * @throws ConfigError
     */
    public static function apply(callable $getenv, array $extra = []): Settings
    {
        $s = Settings::load($getenv);
        // прочее из файлов может быть секретом (пароли, ключи) — как секреты
        foreach ($extra as $k => $v) {
            if (self::fromProcess($k) === '') {
                self::putSecret($k, $v);
            }
        }
        self::put('APP_ENV', $s->laravelEnv());
        self::put('APP_STAGE', $s->stage);
        self::put('APP_URL', $s->publicUrl);
        self::putSecret('APP_KEY', $s->appKey);
        self::putSecret('DATABASE_URL', $s->databaseUrl);
        self::put('NO_DATABASE', $s->noDatabase ? 'true' : 'false');
        self::put('TRUSTED_PROXIES', implode(',', $s->trustedProxies));
        self::put('SESSION_SECURE_COOKIE', $s->secureCookies() ? 'true' : 'false');
        self::$settings = $s;

        return $s;
    }

    private static function fromProcess(string $k): string
    {
        $v = getenv($k);
        if ($v === false || $v === '') {
            $v = $_SERVER[$k] ?? $_ENV[$k] ?? '';
        }

        return is_string($v) ? $v : '';
    }

    private static function put(string $k, string $v): void
    {
        putenv($k.'='.$v);
        $_ENV[$k] = $v;
        $_SERVER[$k] = $v;
    }

    /**
     * Секрет — в окружение процесса и $_ENV (их читает env() Laravel), но не в $_SERVER: оттуда его
     * копирует Request (server bag) и выводят дампы. Уже лежащий в $_SERVER (окружение CLI)
     * обновляется: env() читает $_SERVER первым.
     */
    private static function putSecret(string $k, string $v): void
    {
        putenv($k.'='.$v);
        $_ENV[$k] = $v;
        if (array_key_exists($k, $_SERVER)) {
            $_SERVER[$k] = $v;
        }
    }

    /** Отказ до старта: консоль — код 2 и причина в stderr, веб — 503 и причина в журнал (не клиенту). */
    private static function refuse(string $why, bool $cli): never
    {
        $line = json_encode(['level' => 'error', 'message' => 'config', 'error' => $why, 'time' => date(DATE_ATOM)], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($cli) {
            fwrite(STDERR, $line."\n");
            exit(2);
        }
        error_log((string) $line);
        $id = bin2hex(random_bytes(8));
        http_response_code(503);
        header('Content-Type: application/json; charset=utf-8');
        header('X-Request-Id: '.$id);
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: no-store');
        echo json_encode(['error' => 'unavailable', 'request_id' => $id]);
        exit;
    }
}

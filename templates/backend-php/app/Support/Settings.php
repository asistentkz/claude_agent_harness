<?php

namespace App\Support;

/**
 * Настройки сервиса из окружения; отказывает в сочетаниях, опасных на проде.
 * Значение секрета никогда не попадает в текст отказа.
 */
final readonly class Settings
{
    public const STAGES = ['dev' => 'local', 'test' => 'testing', 'prod' => 'production'];

    // Только прокси на этой же машине (образ — в сети хоста): X-Forwarded-For от остальных не
    // принимается. Своя запись — адрес прокси с /32, не целая сеть: из сети подделает адрес любой.
    public const DEFAULT_TRUSTED_PROXIES = ['127.0.0.1/32', '::1/128'];

    public const DEFAULT_PUBLIC_URL = 'http://localhost:8080';

    /**
     * @param  list<string>  $trustedProxies
     */
    public function __construct(
        public string $stage,
        public string $publicUrl,
        public string $databaseUrl,
        public bool $noDatabase,
        public string $appKey,
        public array $trustedProxies,
    ) {}

    /**
     * @param  callable(string): string  $getenv  пустая строка — переменной нет
     *
     * @throws ConfigError
     */
    public static function load(callable $getenv): self
    {
        $stage = strtolower(trim($getenv('APP_ENV')));
        if ($stage === '') {
            throw new ConfigError('APP_ENV is not set: prod on the production host, dev or test elsewhere');
        }
        if (! isset(self::STAGES[$stage])) {
            throw new ConfigError(sprintf('APP_ENV: want dev, test or prod, got "%s"', $stage));
        }

        $publicUrl = self::normalizePublicUrl(trim($getenv('PUBLIC_URL')) ?: self::DEFAULT_PUBLIC_URL);

        $noDb = strtolower(trim($getenv('NO_DATABASE')));
        $noDatabase = match ($noDb) {
            '', 'false', '0' => false,
            'true', '1' => true,
            default => throw new ConfigError(sprintf('NO_DATABASE: want true or false, got "%s"', $noDb)),
        };

        $proxies = self::DEFAULT_TRUSTED_PROXIES;
        if (($raw = $getenv('TRUSTED_PROXIES')) !== '') {
            $proxies = array_map('trim', explode(',', $raw));
        }
        foreach ($proxies as $p) {
            if (! Net::isCidr($p)) {
                throw new ConfigError(sprintf('TRUSTED_PROXIES: "%s" is not a CIDR (want e.g. 127.0.0.1/32)', $p));
            }
        }

        $settings = new self(
            stage: $stage,
            publicUrl: $publicUrl,
            databaseUrl: trim($getenv('DATABASE_URL')),
            noDatabase: $noDatabase,
            appKey: trim($getenv('APP_KEY')),
            trustedProxies: $proxies,
        );
        $settings->validate();

        return $settings;
    }

    private function validate(): void
    {
        if ($this->databaseUrl === '' && ! $this->noDatabase) {
            throw new ConfigError('DATABASE_URL is not set: run init-env, or set NO_DATABASE=true if the product keeps no data of its own');
        }
        if ($this->databaseUrl !== '' && $this->noDatabase) {
            throw new ConfigError('DATABASE_URL and NO_DATABASE=true are both set: pick one');
        }
        if ($this->appKey !== '' && ! self::validKey($this->appKey)) {
            throw new ConfigError('APP_KEY: want base64: and 32 random bytes; generate a new one with init-env');
        }
        // В отличие от Go, ключ нужен и в dev: php -S и Apache живут запросами, случайный ключ
        // на процесс не пережил бы и одной формы входа.
        if (! $this->noDatabase && $this->appKey === '') {
            throw new ConfigError('APP_KEY is not set: required with a database (sessions and cookies are encrypted with it); run init-env');
        }
    }

    public function laravelEnv(): string
    {
        return self::STAGES[$this->stage];
    }

    /** Secure у cookie: без него только dev по обычному http. */
    public function secureCookies(): bool
    {
        return $this->stage !== 'dev' || str_starts_with($this->publicUrl, 'https://');
    }

    /** Откат миграций удаляет таблицы с данными. */
    public function downMigrationAllowed(): bool
    {
        return $this->stage === 'dev' || $this->stage === 'test';
    }

    private static function validKey(string $key): bool
    {
        if (! str_starts_with($key, 'base64:')) {
            return false;
        }
        $raw = base64_decode(substr($key, 7), true);

        return $raw !== false && strlen($raw) === 32;
    }

    /** Схема и хост: "https://App.example.com/" → "https://app.example.com". Путь — отказ. */
    private static function normalizePublicUrl(string $raw): string
    {
        $u = parse_url($raw);
        if ($u === false || ! in_array($u['scheme'] ?? '', ['http', 'https'], true) || ($u['host'] ?? '') === '') {
            throw new ConfigError(sprintf('PUBLIC_URL: want http:// or https:// with a host, got "%s"', $raw));
        }
        if (trim($u['path'] ?? '', '/') !== '' || isset($u['query']) || isset($u['fragment']) || isset($u['user'])) {
            throw new ConfigError(sprintf('PUBLIC_URL: scheme and host only, without path or query, got "%s"', $raw));
        }

        return $u['scheme'].'://'.strtolower($u['host']).(isset($u['port']) ? ':'.$u['port'] : '');
    }
}

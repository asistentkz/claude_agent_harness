<?php

namespace App\Support;

use Symfony\Component\HttpFoundation\IpUtils;

/** Адреса: CIDR, loopback, ключ клиента для блокировок (IPv6 — по сети /64). */
final class Net
{
    public static function isCidr(string $value): bool
    {
        $parts = explode('/', $value);
        if (count($parts) !== 2 || ! ctype_digit($parts[1])) {
            return false;
        }
        $bin = @inet_pton($parts[0]);
        if ($bin === false) {
            return false;
        }

        return (int) $parts[1] <= strlen($bin) * 8;
    }

    /** 127.0.0.0/8, ::1 и ::ffff:127.x — эта же машина. */
    public static function isLoopbackIp(?string $ip): bool
    {
        if ($ip === null || $ip === '') {
            return false;
        }
        $bin = @inet_pton($ip);
        if ($bin === false) {
            return false;
        }
        if (strlen($bin) === 4) {
            return $bin[0] === "\x7f";
        }
        if ($bin === inet_pton('::1')) {
            return true;
        }

        return str_starts_with($bin, str_repeat("\0", 10)."\xff\xff") && $bin[12] === "\x7f";
    }

    /**
     * Частный адрес (10/8, 172.16/12, 192.168/16, fc00::/7…), которому X-Forwarded-For не доверен:
     * так выглядит прокси за мостом Docker, не записанный в TRUSTED_PROXIES.
     *
     * @param  list<string>  $trusted
     */
    public static function isUntrustedPrivatePeer(string $ip, array $trusted): bool
    {
        if (filter_var($ip, FILTER_VALIDATE_IP) === false || self::isLoopbackIp($ip)) {
            return false;
        }
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE) !== false) {
            return false;
        }

        return ! IpUtils::checkIp($ip, $trusted);
    }

    /** Хост базы на этой машине: localhost, loopback или сокет (путь, пустой хост). */
    public static function isLocalHost(string $host): bool
    {
        $host = trim($host, '[]');

        return $host === '' || str_starts_with($host, '/') || strcasecmp($host, 'localhost') === 0 || self::isLoopbackIp($host);
    }

    /** Часть ключа блокировки по адресу: IPv4 как есть, IPv6 — его сеть /64, которой клиент владеет целиком. */
    public static function attemptKey(string $ip): string
    {
        $bin = @inet_pton($ip);
        if ($bin === false) {
            return $ip;
        }
        if (strlen($bin) === 16 && str_starts_with($bin, str_repeat("\0", 10)."\xff\xff")) {
            return (string) inet_ntop(substr($bin, 12));
        }
        if (strlen($bin) === 4) {
            return (string) inet_ntop($bin);
        }

        return inet_ntop(substr($bin, 0, 8).str_repeat("\0", 8)).'/64';
    }

    /** Сеть адреса для журнала: /24 для IPv4, /48 для IPv6. */
    public static function maskIp(string $ip): string
    {
        $bin = @inet_pton($ip);
        if ($bin === false) {
            return 'invalid';
        }
        if (strlen($bin) === 4) {
            return inet_ntop(substr($bin, 0, 3)."\0").'/24';
        }

        return inet_ntop(substr($bin, 0, 6).str_repeat("\0", 10)).'/48';
    }
}

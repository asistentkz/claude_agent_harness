<?php

namespace App\Support;

use Illuminate\Contracts\Cache\LockProvider;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Сбои: счётчик по классам (файловый кеш — переживает запросы php -S и Apache) и запись в журнал
 * без секретов. Клиенту — только код internal и request_id (App\Support\Respond).
 */
final class Faults
{
    private const KEY = 'metrics:faults';

    public static function report(Throwable $e, string $class = 'unhandled'): void
    {
        self::count($class);
        $request = app()->runningInConsole() ? null : request();
        Log::error('fault', [
            'class' => $class,
            'error' => self::safeMessage($e),
            'at' => $e->getFile().':'.$e->getLine(),
            'trace' => $e->getTraceAsString(),
            'request_id' => $request !== null ? Respond::requestId($request) : '',
            'method' => $request?->method() ?? '',
            // шаблон маршрута (/invite/{token}), а не путь: в пути бывает токен
            'route' => $request?->route()?->uri() ?? 'unmatched',
        ]);
    }

    /** Текст ошибки без значений: у ошибки запроса — только SQL с плейсхолдерами и код SQLSTATE. */
    public static function safeMessage(Throwable $e): string
    {
        if ($e instanceof QueryException) {
            return sprintf('%s: SQLSTATE %s in "%s"', $e::class, (string) $e->getCode(), $e->getSql());
        }

        return $e::class.': '.$e->getMessage();
    }

    /** +1 под замком файлового кеша: параллельные процессы php не теряют счёт друг друга. */
    public static function count(string $class): void
    {
        try {
            $store = Cache::store('file');
            $add = function () use ($store, $class): void {
                $all = $store->get(self::KEY, []);
                $all = is_array($all) ? $all : [];
                $all[$class] = (int) ($all[$class] ?? 0) + 1;
                $store->forever(self::KEY, $all);
            };
            $locks = $store->getStore();
            if ($locks instanceof LockProvider) {
                $locks->lock(self::KEY.':lock', 5)->block(2, $add);
            } else {
                $add();
            }
        } catch (Throwable) {
            // счётчик не должен ронять ответ об ошибке
        }
    }

    /** Текст для /internal/metrics в формате Prometheus. */
    public static function metrics(): string
    {
        $out = "# HELP app_faults_total Server faults by class.\n# TYPE app_faults_total counter\n";
        try {
            $all = Cache::store('file')->get(self::KEY, []);
        } catch (Throwable) {
            $all = [];
        }
        $all = is_array($all) ? $all : [];
        ksort($all);
        foreach ($all as $class => $n) {
            $out .= sprintf("app_faults_total{class=\"%s\"} %d\n", addcslashes((string) $class, "\\\"\n"), (int) $n);
        }

        return $out;
    }
}

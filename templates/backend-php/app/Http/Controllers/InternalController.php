<?php

namespace App\Http\Controllers;

use App\Support\Faults;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Служебное за LoopbackOnly: готовность (с базой, честный 503) и метрики (счётчик сбоев).
 * Снаружи готовность была бы безлимитным способом нагрузить базу.
 */
final class InternalController
{
    public function readyz(): JsonResponse
    {
        $failed = [];
        if (config('app.no_database') !== true) {
            try {
                DB::select('SELECT 1');
            } catch (Throwable $e) {
                $failed['db'] = 'unavailable';
                Log::warning('readiness check failed', ['check' => 'db', 'error' => $e::class]);
            }
        }

        return new JsonResponse(
            ['status' => $failed === [] ? 'ok' : 'unavailable', 'failed' => (object) $failed],
            $failed === [] ? 200 : 503,
        );
    }

    public function metrics(): Response
    {
        return new Response(Faults::metrics(), 200, ['Content-Type' => 'text/plain; version=0.0.4; charset=utf-8']);
    }
}

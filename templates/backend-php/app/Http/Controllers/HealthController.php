<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;

/** /healthz: процесс жив. Без базы: медленная база не должна приводить к перезапуску здорового процесса. */
final class HealthController
{
    public function __invoke(): JsonResponse
    {
        return new JsonResponse(['status' => 'ok']);
    }
}

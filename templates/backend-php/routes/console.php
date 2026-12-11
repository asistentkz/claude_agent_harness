<?php

// Планировщик: php artisan schedule:work (в образе — отдельным процессом, см. Dockerfile).
// Каждая растущая таблица — со своей задачей чистки с первого дня, как auth:cleanup.

use Illuminate\Support\Facades\Schedule;

if (config('app.no_database') !== true) {
    Schedule::command('auth:cleanup')->hourly()->withoutOverlapping();
}

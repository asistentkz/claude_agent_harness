<?php

// Маршруты. Без базы входа нет: /login, /invite и главная не регистрируются (404).
// API продукта — группа prefix('api') с лимитом; вошедшего пользователя — middleware('auth').

use App\Http\Controllers\HealthController;
use App\Http\Controllers\HomeController;
use App\Http\Controllers\InternalController;
use App\Http\Controllers\InviteController;
use App\Http\Controllers\LoginController;
use App\Http\Middleware\AbsoluteSessionLifetime;
use App\Http\Middleware\LoopbackOnly;
use App\Http\Middleware\PrivatePages;
use Illuminate\Support\Facades\Route;

Route::get('/healthz', HealthController::class);

Route::middleware(LoopbackOnly::class)->prefix('internal')->group(function (): void {
    Route::get('/readyz', [InternalController::class, 'readyz']);
    Route::get('/metrics', [InternalController::class, 'metrics']);
});

if (config('app.no_database') !== true) {
    Route::middleware(['web', PrivatePages::class, AbsoluteSessionLifetime::class])->group(function (): void {
        Route::get('/login', [LoginController::class, 'show']);
        Route::post('/login', [LoginController::class, 'login'])->middleware('throttle:auth-forms');
        Route::post('/logout', [LoginController::class, 'logout']);
        Route::get('/invite/{token}', [InviteController::class, 'show']);
        Route::post('/invite/{token}', [InviteController::class, 'store'])->middleware('throttle:auth-forms');
        Route::get('/', HomeController::class)->middleware('auth');
    });
}

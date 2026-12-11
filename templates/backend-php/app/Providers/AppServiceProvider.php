<?php

namespace App\Providers;

use App\Support\Net;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Console\Events\CommandStarting;
use Illuminate\Foundation\Http\Middleware\PreventRequestForgery;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    /** Команды, которым нужна база: без неё — понятный отказ с кодом 2, а не трасса PDO. */
    public const DB_COMMANDS = ['migrate', 'admin:first', 'user:create-qa', 'auth:cleanup', 'db:seed', 'db:wipe'];

    public function boot(): void
    {
        // Откат и пересоздание миграций удаляют таблицы с данными: вне dev/test запрещены.
        DB::prohibitDestructiveCommands(! in_array(config('app.stage'), ['dev', 'test'], true));

        // CSRF без токена принимается только по Sec-Fetch-Site: same-origin; соседний поддомен
        // (same-site) — с токеном, как у Go. Так по умолчанию, здесь — явно.
        PreventRequestForgery::allowSameSite(false);

        // Формы, которые проверяют пароль или ссылку: место для целого офиса за одним адресом,
        // а перебор пароля упирается ещё и в блок пары «логин + адрес». IPv6 — по сети /64: клиент
        // владеет ею целиком. Кеш — файловый.
        RateLimiter::for('auth-forms', fn (Request $request) => Limit::perMinute(30)->by(Net::attemptKey((string) $request->ip())));

        Event::listen(CommandStarting::class, function (CommandStarting $event): void {
            $name = (string) $event->command;
            $needsDb = str_starts_with($name, 'migrate') || in_array($name, self::DB_COMMANDS, true);
            if ($needsDb && config('app.no_database') === true) {
                fwrite(STDERR, "{$name} needs a database: set DATABASE_URL instead of NO_DATABASE=true\n");
                exit(2);
            }
        });
    }
}

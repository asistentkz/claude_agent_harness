<?php

namespace App\Console\Commands;

use App\Auth\Accounts;
use App\Support\Secrets;
use Illuminate\Console\Command;
use Throwable;

/**
 * Первый админ: ссылка-приглашение — в ../secrets/first-admin.txt (0600), в консоль — только путь.
 * Только пока админа нет: никакого «первый зарегистрировавшийся — админ».
 */
final class AdminFirst extends Command
{
    protected $signature = 'admin:first {--login= : логин первого администратора}';

    protected $description = 'Создать первого администратора; ссылка — в secrets/first-admin.txt';

    public function handle(Accounts $accounts): int
    {
        $login = trim((string) $this->option('login'));
        if ($login === '') {
            $this->error('php artisan admin:first --login=<login>: the login is required');

            return 2;
        }
        // каталог — первым: админ без места для ссылки никогда бы её не получил, а повтор отказан
        try {
            Secrets::ensureDir();
        } catch (Throwable $e) {
            $this->error($e->getMessage());

            return 1;
        }
        try {
            $token = $accounts->createFirstAdmin($login);
        } catch (Throwable $e) {
            $this->error($e->getMessage());

            return 1;
        }
        $path = Secrets::write('first-admin.txt', rtrim((string) config('app.url'), '/').'/invite/'.$token."\n");
        $this->line("The first admin's sign-in link is in {$path}, valid for 7 days. Open the file, pass the link on, then delete the file.");

        return 0;
    }
}

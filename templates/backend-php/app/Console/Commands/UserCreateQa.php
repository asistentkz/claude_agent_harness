<?php

namespace App\Console\Commands;

use App\Auth\Accounts;
use App\Auth\Tokens;
use App\Models\User;
use App\Support\Net;
use App\Support\Secrets;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * Пользователь для проверки экрана: логин и пароль — в ../secrets/qa-user.json (0600) для драйвера QA.
 * Только APP_ENV=dev или test и только база на этой машине (--allow-remote-db — явное решение
 * человека про одноразовую тестовую базу). Повторный запуск задаёт новый пароль.
 */
final class UserCreateQa extends Command
{
    public const LOGIN = 'qa-user';

    protected $signature = 'user:create-qa {--allow-remote-db : база не на этой машине, но одноразовая тестовая}';

    protected $description = 'Тестовый пользователь для QA (только dev/test); данные — в secrets/qa-user.json';

    public function handle(Accounts $accounts, Tokens $tokens): int
    {
        $stage = (string) config('app.stage');
        if (! in_array($stage, ['dev', 'test'], true)) {
            $this->error("user:create-qa needs APP_ENV=dev or test, got \"{$stage}\": a QA user with a password in a file has no place in production");

            return 1;
        }
        $allowRemote = (bool) $this->option('allow-remote-db');
        // до подключения: APP_ENV=dev с боевой DATABASE_URL посадил бы QA-пользователя с паролем в файле на прод
        $remote = array_values(array_filter(self::databaseHosts((string) config('database.connections.pgsql.url')), fn (string $h): bool => ! Net::isLocalHost($h)));
        if (! $allowRemote && $remote !== []) {
            return $this->refuseRemote(sprintf('the database host "%s" is not this machine', $remote[0]));
        }
        // libpq берёт адрес и из окружения: PGHOSTADDR важнее хоста строки, PGSERVICE подставляет свои параметры
        $env = [];
        foreach (['PGHOSTADDR', 'PGHOST', 'PGSERVICE'] as $name) {
            $env[$name] = (string) getenv($name);
        }
        if (! $allowRemote && ($why = self::envProblem($env)) !== null) {
            return $this->refuseRemote($why);
        }
        // после подключения и до записи: куда подключились на деле (сокет — NULL)
        if (! $allowRemote) {
            $row = DB::selectOne('SELECT inet_server_addr()::text AS addr');
            $addr = is_object($row) && is_string($row->addr ?? null) ? $row->addr : null;
            if (! self::serverAddrIsLocal($addr)) {
                return $this->refuseRemote('the database server answers from a non-loopback address');
            }
        }

        $password = rtrim(strtr(base64_encode(random_bytes(18)), '+/', '-_'), '=');
        $user = User::query()->where('login', self::LOGIN)->first();
        if ($user === null) {
            $accounts->createUser(self::LOGIN, $password, User::ROLE_USER);
        } elseif ($user->role !== User::ROLE_USER) {
            $this->error(sprintf('user "%s" exists with role "%s": create-qa only refreshes a plain user', self::LOGIN, $user->role));

            return 1;
        } elseif ($tokens->setPassword($tokens->issue($user->id, Tokens::RESET), $password) !== Tokens::OK) {
            $this->error('user:create-qa: the password was not set');

            return 1;
        }

        $path = Secrets::write('qa-user.json', (string) json_encode(['login' => self::LOGIN, 'password' => $password]));
        $this->line("QA user credentials are in {$path}.");

        return 0;
    }

    private function refuseRemote(string $why): int
    {
        $this->error("user:create-qa: {$why}; a QA user with a password in a file belongs only in a local database (add --allow-remote-db if this one really is a disposable test database)");

        return 2;
    }

    /**
     * Переменные libpq, которые уводят подключение с этой машины: PGSERVICE — всегда (его параметры
     * не проверить), PGHOSTADDR и PGHOST — если не loopback, localhost или сокет. → причина или null.
     *
     * @param  array<string, string>  $env
     */
    public static function envProblem(array $env): ?string
    {
        if (trim($env['PGSERVICE'] ?? '') !== '') {
            return 'PGSERVICE is set and may point anywhere';
        }
        foreach (['PGHOSTADDR', 'PGHOST'] as $name) {
            $value = trim($env[$name] ?? '');
            if ($value === '') {
                continue;
            }
            foreach (explode(',', $value) as $host) {
                if (! Net::isLocalHost(trim($host))) {
                    return sprintf('%s points to "%s", not this machine', $name, trim($host));
                }
            }
        }

        return null;
    }

    /** Ответ inet_server_addr(): NULL — сокет этой машины, иначе только loopback. */
    public static function serverAddrIsLocal(?string $addr): bool
    {
        if ($addr === null || $addr === '') {
            return true;
        }

        return Net::isLoopbackIp(explode('/', $addr)[0]);
    }

    /**
     * Хосты из строки подключения libpq (postgres://user@h1,h2:5432/db?host=…); пустой — сокет
     * этой машины. Значение URL не печатается: в нём пароль.
     *
     * @return list<string>
     */
    public static function databaseHosts(string $url): array
    {
        if (preg_match('#^[a-z][a-z0-9+.-]*://(?:[^@/?]*@)?([^/?]*)#i', $url, $m) !== 1) {
            return ['?'];
        }
        $hosts = [];
        foreach (explode(',', $m[1]) as $h) {
            $hosts[] = (string) preg_replace('/:\d+$/', '', $h);
        }
        parse_str((string) parse_url('http://x/?'.(explode('?', $url, 2)[1] ?? ''), PHP_URL_QUERY), $q);
        if (isset($q['host']) && is_string($q['host'])) {
            $hosts = explode(',', $q['host']);
        }

        return $hosts;
    }
}

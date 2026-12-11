<?php

// Таблицы входа (guides/auth.md, §2) — тот же DDL, что у каркасов Go и Python; сессии — таблица
// драйвера database Laravel. Секреты — только хеши: password_hash — argon2id, token_hash — SHA-256.
// Применённую миграцию не правят: изменения — новым файлом с up и down.

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        DB::unprepared(<<<'SQL'
            CREATE TABLE users (
                id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                login         text        NOT NULL UNIQUE CHECK (login <> '' AND login = lower(btrim(login))),
                -- Empty until the person sets a password through an invite link.
                password_hash text        NOT NULL DEFAULT '',
                role          text        NOT NULL CHECK (role IN ('admin', 'user')),
                disabled_at   timestamptz,
                created_at    timestamptz NOT NULL DEFAULT now()
            );

            CREATE TABLE login_attempts (
                login             text        NOT NULL,
                ip                text        NOT NULL,
                failed_count      integer     NOT NULL DEFAULT 0,
                window_started_at timestamptz,
                blocked_until     timestamptz,
                -- Blocks in a row: each next block lasts twice as long.
                blocks            integer     NOT NULL DEFAULT 0,
                PRIMARY KEY (login, ip)
            );

            CREATE TABLE auth_tokens (
                id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                kind       text        NOT NULL CHECK (kind IN ('invite', 'reset')),
                token_hash text        NOT NULL UNIQUE,
                user_id    bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
                expires_at timestamptz NOT NULL,
                used_at    timestamptz,
                created_by bigint      REFERENCES users (id) ON DELETE SET NULL,
                created_at timestamptz NOT NULL DEFAULT now()
            );
            CREATE INDEX auth_tokens_open_idx ON auth_tokens (user_id, kind) WHERE used_at IS NULL;
            CREATE INDEX auth_tokens_expires_at_idx ON auth_tokens (expires_at);
            SQL);

        Schema::create('sessions', function (Blueprint $table): void {
            $table->string('id')->primary();
            $table->foreignId('user_id')->nullable()->index()->constrained()->cascadeOnDelete();
            $table->string('ip_address', 45)->nullable();
            $table->text('user_agent')->nullable();
            $table->longText('payload');
            $table->integer('last_activity')->index();
        });
    }

    public function down(): void
    {
        Schema::drop('sessions');
        DB::unprepared('DROP TABLE auth_tokens; DROP TABLE login_attempts; DROP TABLE users;');
    }
};

<?php

namespace Tests\Unit\Console\Commands;

use App\Console\Commands\UserCreateQa;
use PHPUnit\Framework\TestCase;

final class UserCreateQaTest extends TestCase
{
    public function test_database_hosts_from_libpq_uri(): void
    {
        $this->assertSame(['localhost'], UserCreateQa::databaseHosts('postgres://app:pw@localhost:5432/app?sslmode=disable'));
        $this->assertSame(['db.example.com'], UserCreateQa::databaseHosts('postgresql://app@db.example.com/app'));
        $this->assertSame(['127.0.0.1', 'db.example.com'], UserCreateQa::databaseHosts('postgres://app@127.0.0.1:5432,db.example.com:5433/app'));
        $this->assertSame(['[::1]'], UserCreateQa::databaseHosts('postgres://app@[::1]:5432/app'));
        $this->assertSame(['/var/run/postgresql'], UserCreateQa::databaseHosts('postgres:///app?host=/var/run/postgresql'));
        $this->assertSame([''], UserCreateQa::databaseHosts('postgres:///app'));
        $this->assertSame(['?'], UserCreateQa::databaseHosts('not a url'));
    }

    public function test_libpq_environment_that_leads_away_is_refused(): void
    {
        $this->assertNull(UserCreateQa::envProblem([]));
        $this->assertNull(UserCreateQa::envProblem(['PGHOST' => 'localhost', 'PGHOSTADDR' => '127.0.0.1', 'PGSERVICE' => '']));
        $this->assertNull(UserCreateQa::envProblem(['PGHOST' => '/var/run/postgresql', 'PGHOSTADDR' => '::1']));
        $this->assertStringContainsString('PGHOSTADDR', (string) UserCreateQa::envProblem(['PGHOSTADDR' => '198.51.100.3']));
        $this->assertStringContainsString('PGHOST', (string) UserCreateQa::envProblem(['PGHOST' => 'localhost,db.example.com']));
        $this->assertStringContainsString('PGSERVICE', (string) UserCreateQa::envProblem(['PGSERVICE' => 'local']));
    }

    public function test_server_address_after_connecting(): void
    {
        $this->assertTrue(UserCreateQa::serverAddrIsLocal(null), 'сокет — NULL');
        $this->assertTrue(UserCreateQa::serverAddrIsLocal('127.0.0.1'));
        $this->assertTrue(UserCreateQa::serverAddrIsLocal('::1/128'));
        $this->assertFalse(UserCreateQa::serverAddrIsLocal('198.51.100.3'));
        $this->assertFalse(UserCreateQa::serverAddrIsLocal('2001:db8::1'));
    }
}

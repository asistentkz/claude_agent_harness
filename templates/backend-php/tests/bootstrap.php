<?php

// Загрузка тестов. Окружение приложения тесты собирают сами (Tests\TestCase::createApplication):
// .env разработчика не читается, база — только TEST_DATABASE_URL.

require __DIR__.'/../vendor/autoload.php';

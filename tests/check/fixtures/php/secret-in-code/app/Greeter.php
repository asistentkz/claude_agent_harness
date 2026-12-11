<?php

namespace App;

// Значение ключа подставляет тест на месте метки: в репозитории секрета нет.
final class Greeter
{
    private const API_KEY = '__SECRET__';

    public function greet(string $name): string
    {
        return 'Привет, '.$name.'!'.(self::API_KEY === '' ? '' : '');
    }
}

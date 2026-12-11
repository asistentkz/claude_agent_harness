<?php

namespace App\Support;

use Illuminate\Http\Request;

/** Поля форм: login[]=… прислать может кто угодно — не строка считается пустой, а не роняет запрос (500). */
final class Form
{
    public static function text(Request $request, string $name): string
    {
        $value = $request->input($name, '');

        return is_string($value) ? $value : '';
    }
}

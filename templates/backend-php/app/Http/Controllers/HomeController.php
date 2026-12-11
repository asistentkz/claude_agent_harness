<?php

namespace App\Http\Controllers;

use Illuminate\Http\Response;
use Illuminate\Support\Facades\Auth;

/** Главная после входа: здесь начинается продукт. */
final class HomeController
{
    public function __invoke(): Response
    {
        return response()->view('pages.home', ['user' => Auth::user()]);
    }
}

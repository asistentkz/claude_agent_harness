@extends('layout')

@section('title', 'Вход')

@section('content')
<main class="card" data-qa="screen_login">
  <h1>Вход</h1>
  @isset($error)<p class="error" role="alert" data-qa="login_error">{{ $error }}</p>@endisset
  <form method="post" action="/login">
    @csrf
    <label for="login">Логин</label>
    <input id="login" name="login" type="text" autocomplete="username" required maxlength="254" autofocus data-qa="login_username">
    <label for="password">Пароль</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required maxlength="128" data-qa="login_password">
    <button type="submit" data-qa="login_submit">Войти</button>
  </form>
  <p class="hint">Регистрации нет: доступ выдаёт администратор ссылкой-приглашением.</p>
</main>
@endsection

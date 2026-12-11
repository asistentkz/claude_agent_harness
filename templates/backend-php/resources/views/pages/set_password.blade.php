@extends('layout')

@section('title', 'Новый пароль')

@section('content')
<main class="card" data-qa="screen_set_password">
  <h1>Задайте пароль</h1>
  @isset($error)<p class="error" role="alert" data-qa="set_password_error">{{ $error }}</p>@endisset
  <form method="post">
    @csrf
    <label for="password">Пароль</label>
    <input id="password" name="password" type="password" autocomplete="new-password" required minlength="12" maxlength="128" data-qa="set_password_password">
    <p class="hint">От 12 до 128 символов. Частые пароли и пароль, совпадающий с логином, не подойдут.</p>
    <button type="submit" data-qa="set_password_submit">Сохранить</button>
  </form>
</main>
@endsection

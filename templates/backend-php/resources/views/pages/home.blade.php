@extends('layout')

@section('title', 'Главная')

@section('content')
<main data-qa="screen_home">
  <header class="bar">
    @isset($user)<span class="who" data-qa="home_user">{{ $user->login }}</span>@endisset
    <form method="post" action="/logout">
      @csrf
      <button type="submit" data-qa="home_logout">Выйти</button>
    </form>
  </header>
  <section class="card">
    <h1>Вы вошли</h1>
    <p>Здесь начинается продукт.</p>
  </section>
</main>
@endsection

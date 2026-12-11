@extends('layout')

@section('title', $title ?? 'Ошибка')

@section('content')
<main class="card" data-qa="screen_error">
  <h1>{{ $title ?? 'Ошибка' }}</h1>
  @isset($message)<p role="alert" data-qa="error_message">{{ $message }}</p>@endisset
  @if (! empty($requestId))<p class="hint">Код запроса для обращения: <span data-qa="error_request_id">{{ $requestId }}</span></p>@endif
  <a href="/" data-qa="error_home">На главную</a>
</main>
@endsection

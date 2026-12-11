<?php

namespace App\Support;

use Illuminate\Auth\AuthenticationException;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Throwable;

/**
 * Один формат ошибки на весь API: {"error": код, "message"?: текст, "request_id": номер}.
 * Браузер получает страницу pages/error с тем же кодом ответа; причина сбоя — только в журнале.
 */
final class Respond
{
    public const CODES = [
        400 => 'bad_request',
        401 => 'unauthorized',
        403 => 'forbidden',
        404 => 'not_found',
        405 => 'method_not_allowed',
        413 => 'too_large',
        419 => 'csrf_mismatch',
        422 => 'invalid',
        429 => 'rate_limited',
        503 => 'unavailable',
    ];

    private const TEXTS = [
        403 => ['Нет доступа', 'Действие не разрешено. Обновите страницу и попробуйте ещё раз.'],
        404 => ['Страница не найдена', 'Такой страницы нет. Проверьте адрес.'],
        413 => ['Слишком большой запрос', 'Отправленные данные слишком велики.'],
        419 => ['Страница устарела', 'Форма устарела. Обновите страницу и попробуйте ещё раз.'],
        429 => ['Слишком много попыток', 'Подождите немного и попробуйте снова.'],
        503 => ['Сервис занят', 'Сейчас слишком много запросов. Попробуйте через минуту.'],
    ];

    /** Путь под /api/ или Accept: application/json — вызов API; остальное — браузер, ему страница. */
    public static function wantsJson(Request $request): bool
    {
        return $request->is('api', 'api/*') || str_contains((string) $request->header('Accept'), 'application/json');
    }

    public static function requestId(?Request $request = null): string
    {
        $id = ($request ?? request())->attributes->get('request_id');

        return is_string($id) ? $id : '';
    }

    public static function code(int $status): string
    {
        return self::CODES[$status] ?? ($status >= 500 ? 'internal' : 'bad_request');
    }

    /**
     * Ответ с ошибкой в общем формате (или страница ошибки для браузера).
     *
     * @param  array<string, string>  $headers
     */
    public static function error(Request $request, int $status, string $message = '', array $headers = []): Response
    {
        if (! self::wantsJson($request)) {
            $page = self::page($request, $status, $headers);
            if ($page !== null) {
                return $page;
            }
        }
        $body = ['error' => self::code($status)];
        if ($message !== '') {
            $body['message'] = $message;
        }
        $body['request_id'] = self::requestId($request);

        return new JsonResponse($body, $status, $headers);
    }

    /**
     * Любое исключение → честный ответ: 4xx как есть, всё прочее — 500 с кодом internal.
     * Готовый ответ (HttpResponseException, abort с ответом) уходит как есть; ошибка проверки
     * данных — 422 в общем формате (API) или страница 422 (браузер), без значений полей.
     */
    public static function exception(Throwable $e, Request $request): Response
    {
        if ($e instanceof HttpResponseException) {
            return $e->getResponse();
        }
        if ($e instanceof ValidationException) {
            return self::error($request, 422, $e->getMessage());
        }
        if ($e instanceof AuthenticationException) {
            return self::wantsJson($request) ? self::error($request, 401) : new RedirectResponse('/login', 303);
        }
        if ($e instanceof HttpExceptionInterface) {
            /** @var array<string, string> $headers */
            $headers = $e->getHeaders();

            return self::error($request, $e->getStatusCode(), '', $headers);
        }

        return self::error($request, 500);
    }

    /**
     * @param  array<string, string>  $headers
     */
    private static function page(Request $request, int $status, array $headers): ?Response
    {
        [$title, $message] = self::TEXTS[$status]
            ?? ($status >= 500
                ? ['Что-то пошло не так', 'Ошибка на нашей стороне. Попробуйте позже.']
                : ['Запрос не выполнен', 'Проверьте данные и попробуйте ещё раз.']);
        try {
            $html = view('pages.error', ['title' => $title, 'message' => $message, 'requestId' => self::requestId($request)])->render();
        } catch (Throwable) {
            return null;
        }

        return new Response($html, $status, ['Content-Type' => 'text/html; charset=utf-8'] + $headers);
    }
}

"""One error shape for the whole API and an honest 500 for every server fault.

{"error": "<code>", "message": "<optional text>", "request_id": "<id>"}

A server fault is 500 with the code "internal": the cause goes to the log and the
fault counter, found by request_id, never to the client — it may carry addresses
or credentials. A browser gets the error page instead of JSON.
"""

import json
from collections.abc import Callable, Mapping
from typing import Any

from starlette.requests import HTTPConnection
from starlette.responses import Response
from starlette.types import Scope

from app import logs
from app.httpkit.metrics import count_fault, route_of

CODE_INTERNAL = "internal"

# Renders the HTML error page for a status; None means "answer JSON instead".
type ErrorPage = Callable[[HTTPConnection, int], Response | None]


class Rejection(Exception):
    """A client error (4xx) or a refusal (503) raised from a dependency."""

    def __init__(self, status: int, code: str, message: str = "", headers: Mapping[str, str] | None = None) -> None:
        super().__init__(f"{status} {code}")
        self.status = status
        self.code = code
        self.message = message
        self.headers = dict(headers or {})


class SeeOther(Exception):
    def __init__(self, location: str) -> None:
        super().__init__(location)
        self.location = location


class Fault(Exception):
    """A server fault raised from a dependency: answered by fault() with its class."""

    def __init__(self, cls: str, cause: BaseException) -> None:
        super().__init__(cls)
        self.cls = cls
        self.cause = cause


def request_id(conn: HTTPConnection | Scope) -> str:
    scope = conn.scope if isinstance(conn, HTTPConnection) else conn
    rid = scope.get("state", {}).get("request_id", "")
    return rid if isinstance(rid, str) else ""


def json_response(status: int, body: Any, headers: Mapping[str, str] | None = None) -> Response:
    content = json.dumps(body, ensure_ascii=False) + "\n"
    return Response(content, status, headers={**(headers or {}), "content-type": "application/json; charset=utf-8"})


def wants_json(conn: HTTPConnection) -> bool:
    """A path under /api/ or Accept: application/json is an API call; anything else is a browser."""
    path = conn.url.path
    return path == "/api" or path.startswith("/api/") or "application/json" in conn.headers.get("accept", "")


def _error_page(conn: HTTPConnection) -> ErrorPage | None:
    app = conn.scope.get("app")
    page = getattr(getattr(app, "state", None), "error_page", None)
    return page if callable(page) else None


def _answer(conn: HTTPConnection, status: int, body: dict[str, str], headers: Mapping[str, str] | None) -> Response:
    if not wants_json(conn) and (page := _error_page(conn)) is not None:
        res = page(conn, status)
        if res is not None:
            res.headers.update(headers or {})
            return res
    return json_response(status, body, headers)


def reject(
    conn: HTTPConnection, status: int, code: str, message: str = "", headers: Mapping[str, str] | None = None
) -> Response:
    """A client error (4xx) or a refusal (503) in the common shape."""
    body = {"error": code, **({"message": message} if message else {}), "request_id": request_id(conn)}
    return _answer(conn, status, body, headers)


def fault(conn: HTTPConnection, cls: str, err: BaseException) -> Response:
    """An honest 500: monitoring and the client both see a failure; the cause stays in the log."""
    count_fault(cls)
    logs.error(
        "fault",
        exc_info=err,
        **{"class": cls},
        err=f"{type(err).__name__}: {err}",
        request_id=request_id(conn),
        method=conn.scope.get("method", ""),
        route=route_of(conn.scope),
    )
    return _answer(conn, 500, {"error": CODE_INTERNAL, "request_id": request_id(conn)}, None)

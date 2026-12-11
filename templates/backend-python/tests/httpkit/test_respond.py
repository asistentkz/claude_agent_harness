import json
import logging
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.requests import HTTPConnection, Request
from starlette.responses import HTMLResponse, Response

from app.httpkit.metrics import fault_count
from app.httpkit.middleware import RequestID
from app.httpkit.respond import fault, json_response, reject, wants_json
from app.server import bare_app


def conn(path: str = "/", accept: str = "", page: bool = False) -> HTTPConnection:
    headers = [(b"accept", accept.encode())] if accept else []
    scope: dict[str, Any] = {
        "type": "http",
        "method": "GET",
        "path": path,
        "headers": headers,
        "state": {"request_id": "rid42"},
    }
    if page:
        app = bare_app()
        app.state.error_page = lambda c, status: HTMLResponse(f"<p>page {status}</p>", status)
        scope["app"] = app
    return HTTPConnection(scope)


def body(res: Response) -> dict[str, str]:
    data: dict[str, str] = json.loads(bytes(res.body))
    return data


def test_json_writes_status_and_type() -> None:
    res = json_response(201, {"a": "б"})
    assert res.status_code == 201
    assert res.headers["content-type"] == "application/json; charset=utf-8"
    assert body(res) == {"a": "б"}


def test_reject_uses_the_error_shape() -> None:
    res = reject(conn("/api/x"), 409, "conflict", "уже есть")
    assert res.status_code == 409
    assert body(res) == {"error": "conflict", "message": "уже есть", "request_id": "rid42"}
    assert "message" not in body(reject(conn("/api/x"), 400, "bad_request"))


def test_fault_answers_honest_500_and_logs_the_route_not_the_cause_to_the_client(
    caplog: pytest.LogCaptureFixture,
) -> None:
    before = fault_count("db")
    with caplog.at_level(logging.ERROR):
        res = fault(conn("/api/x"), "db", RuntimeError("password=hunter2 at 203.0.113.10"))
    assert res.status_code == 500
    assert body(res) == {"error": "internal", "request_id": "rid42"}
    assert b"hunter2" not in bytes(res.body)
    assert fault_count("db") == before + 1
    rec = caplog.records[-1]
    assert rec.getMessage() == "fault"
    assert rec.fields["class"] == "db"  # type: ignore[attr-defined]
    assert rec.fields["request_id"] == "rid42"  # type: ignore[attr-defined]


@pytest.mark.parametrize(
    ("path", "accept", "want"),
    [
        ("/api", "", True),
        ("/api/items", "", True),
        ("/apiary", "", False),
        ("/", "application/json", True),
        ("/", "text/html", False),
    ],
)
def test_wants_json(path: str, accept: str, want: bool) -> None:
    assert wants_json(conn(path, accept)) is want


def test_error_pages_for_browsers_json_for_api() -> None:
    page = reject(conn("/login", page=True), 404, "not_found")
    assert page.status_code == 404
    assert bytes(page.body) == b"<p>page 404</p>"
    api = reject(conn("/api/x", page=True), 404, "not_found")
    assert body(api)["error"] == "not_found"


def test_unknown_route_answers_in_the_error_shape() -> None:
    app = bare_app()
    app.add_middleware(RequestID)
    r = TestClient(app).get("/api/nothing")
    assert r.status_code == 404
    assert r.json() == {"error": "not_found", "request_id": r.headers["x-request-id"]}


def test_request_is_a_connection() -> None:
    assert isinstance(Request({"type": "http", "headers": []}), HTTPConnection)

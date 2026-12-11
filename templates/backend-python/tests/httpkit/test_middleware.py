import ipaddress
import logging
import re
from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.requests import Request
from starlette.types import Receive, Scope, Send

from app.httpkit.metrics import fault_count
from app.httpkit.middleware import (
    CSP,
    ClientIP,
    LimitBody,
    PendingHeaders,
    Recover,
    RequestID,
    SecurityHeaders,
    add_header,
    client_addr,
)
from app.server import bare_app

LOOPBACK = (ipaddress.ip_network("127.0.0.1/32"),)


def crashing_app() -> FastAPI:
    app = bare_app()

    @app.get("/boom")
    def boom() -> None:
        raise RuntimeError("secret detail")

    app.add_middleware(Recover)
    app.add_middleware(RequestID)
    return app


def test_request_id_is_generated_not_trusted() -> None:
    app = bare_app()
    app.add_api_route("/x", lambda: {"ok": True})
    app.add_middleware(RequestID)
    r = TestClient(app).get("/x", headers={"X-Request-Id": "planted"})
    assert re.fullmatch(r"[0-9a-f]{16}", r.headers["x-request-id"])


def test_recover_turns_a_crash_into_an_honest_500(caplog: pytest.LogCaptureFixture) -> None:
    before = fault_count("panic")
    with caplog.at_level(logging.ERROR):
        r = TestClient(crashing_app(), raise_server_exceptions=False).get("/boom")
    assert r.status_code == 500
    assert r.json() == {"error": "internal", "request_id": r.headers["x-request-id"]}
    assert "secret detail" not in r.text
    assert fault_count("panic") == before + 1
    rec = next(x for x in caplog.records if x.getMessage() == "fault")
    assert rec.exc_info is not None, "the stack goes to the log"
    assert rec.fields["route"] == "/boom"  # type: ignore[attr-defined]


def test_security_headers() -> None:
    app = bare_app()
    app.add_api_route("/x", lambda: {"ok": True})
    app.add_middleware(SecurityHeaders, secure=False)
    r = TestClient(app).get("/x")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["x-frame-options"] == "DENY"
    assert r.headers["referrer-policy"] == "no-referrer"
    assert r.headers["content-security-policy"] == CSP
    assert "strict-transport-security" not in r.headers


def test_security_headers_add_hsts_when_secure() -> None:
    app = bare_app()
    app.add_api_route("/x", lambda: {"ok": True})
    app.add_middleware(SecurityHeaders, secure=True)
    assert TestClient(app).get("/x").headers["strict-transport-security"] == "max-age=31536000"


def test_pending_headers_reach_errors_too() -> None:
    app = bare_app()

    @app.get("/x")
    def x(request: Request) -> None:
        add_header(request, "Set-Cookie", "a=1")
        add_header(request, "Set-Cookie", "b=2")
        add_header(request, "Cache-Control", "no-store")
        raise RuntimeError

    app.add_middleware(PendingHeaders)
    app.add_middleware(Recover)
    r = TestClient(app, raise_server_exceptions=False).get("/x")
    assert r.status_code == 500


async def echo_ip(scope: Scope, receive: Receive, send: Send) -> None:
    ip = client_addr(Request(scope))
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": str(ip).encode()})


def ip_of(peer: str, xff: list[str] | None = None) -> str:
    app = ClientIP(echo_ip, LOOPBACK)
    headers = [("x-forwarded-for", v) for v in xff or []]
    c = TestClient(app, client=(peer, 1234))
    return str(c.get("/", headers=headers).text)


def test_client_ip() -> None:
    assert ip_of("203.0.113.5") == "203.0.113.5"
    assert ip_of("203.0.113.5", ["198.51.100.1"]) == "203.0.113.5", "an untrusted peer cannot forward"
    assert ip_of("127.0.0.1", ["198.51.100.1"]) == "198.51.100.1"
    assert ip_of("127.0.0.1", ["203.0.113.66, 198.51.100.1"]) == "198.51.100.1", "read from the right"
    assert ip_of("127.0.0.1", ["203.0.113.66", "198.51.100.1, 127.0.0.1"]) == "198.51.100.1", "every header line"
    assert ip_of("127.0.0.1", ["garbage"]) == "127.0.0.1"
    assert ip_of("not-an-ip") == "None"


def test_limit_body() -> None:
    app = bare_app()

    @app.post("/x")
    async def x(request: Request) -> dict[str, int]:
        return {"n": len(await request.body())}

    app.add_middleware(LimitBody, default=10, limits=[("/api/", 100)])
    c = TestClient(app)
    assert c.post("/x", content=b"12345").json() == {"n": 5}
    assert c.post("/x", content=b"x" * 11).status_code == 413

    def chunks() -> Iterator[bytes]:
        yield b"x" * 6
        yield b"x" * 6

    assert c.post("/x", content=chunks()).status_code == 413

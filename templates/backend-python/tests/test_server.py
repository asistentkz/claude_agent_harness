import asyncio
import socket
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.db import open_engine
from app.deps import build_deps
from app.httpkit.health import Check
from app.server import ServerError, internal_app, listen, public_app, run
from app.settings import Config
from tests.support import make_site

NODB = Config(env="dev", no_database=True)
UNREACHABLE = "postgres://app:app@127.0.0.1:1/app?connect_timeout=1"


def test_service_addresses_are_split() -> None:
    d = build_deps(NODB, None)
    pub, internal = TestClient(public_app(d)), TestClient(internal_app(d))
    assert pub.get("/healthz").status_code == 200
    for path in ("/readyz", "/metrics", "/docs", "/openapi.json"):
        assert pub.get(path).status_code == 404, path
    assert internal.get("/readyz").status_code == 200
    assert internal.get("/metrics").text.startswith("# HELP")
    assert internal.get("/docs").status_code == 404


def test_readyz_fails_when_a_check_fails() -> None:
    engine = open_engine(UNREACHABLE, 2)
    try:
        d = build_deps(Config(env="dev", database_url=UNREACHABLE, session_secret="s" * 32), engine)
        assert TestClient(internal_app(d)).get("/readyz").status_code == 503
        d.checks = [Check("ok", lambda: None)]
        assert TestClient(internal_app(d)).get("/readyz").status_code == 200
    finally:
        engine.dispose()


def test_public_router_middleware() -> None:
    r = TestClient(public_app(build_deps(NODB, None))).get("/healthz")
    for h in ("x-request-id", "x-content-type-options", "content-security-policy"):
        assert h in r.headers


def test_hsts_only_when_served_over_https() -> None:
    plain = TestClient(public_app(build_deps(NODB, None))).get("/healthz")
    secure = TestClient(public_app(build_deps(Config(env="prod", no_database=True), None))).get("/healthz")
    assert "strict-transport-security" not in plain.headers
    assert secure.headers["strict-transport-security"] == "max-age=31536000"


def test_errors_are_a_page_for_browsers_and_json_for_the_api() -> None:
    c = TestClient(public_app(build_deps(NODB, None)))
    page = c.get("/nothing")
    assert page.status_code == 404
    assert 'data-qa="screen_error"' in page.text
    api = c.get("/api/nothing")
    assert api.json() == {"error": "not_found", "request_id": api.headers["x-request-id"]}


def test_sign_in_routes_follow_auth() -> None:
    nodb = TestClient(public_app(build_deps(NODB, None)), follow_redirects=False)
    assert nodb.get("/login").status_code == 404
    assert nodb.get("/").status_code == 404
    assert nodb.get("/static/app.css").status_code == 200
    with_db = make_site().client()
    assert with_db.get("/login").status_code == 200


def test_listen_refuses_a_taken_port() -> None:
    first = listen("127.0.0.1:0")
    try:
        port = first.getsockname()[1]
        first.listen()
        with pytest.raises(ServerError, match=f"listen 127.0.0.1:{port}"):
            listen(f"127.0.0.1:{port}")
    finally:
        first.close()


@contextmanager
def serving(apps: list[FastAPI], grace: float = 5) -> Iterator[tuple[list[str], threading.Event]]:
    """run() in its own thread and loop; yields the base URLs and a 'stopped' flag."""
    socks = [listen("127.0.0.1:0") for _ in apps]
    urls = [f"http://127.0.0.1:{s.getsockname()[1]}" for s in socks]
    loop = asyncio.new_event_loop()
    stop = asyncio.Event()
    stopped = threading.Event()
    errors: list[BaseException] = []

    def main() -> None:
        try:
            loop.run_until_complete(run(list(zip(socks, apps, strict=True)), grace, stop))
        except BaseException as exc:
            errors.append(exc)
        finally:
            stopped.set()

    t = threading.Thread(target=main)
    t.start()
    for url in urls:
        wait_up(url)
    try:
        yield urls, stopped
    finally:
        loop.call_soon_threadsafe(stop.set)
        t.join(30)
        loop.close()
    assert errors == []


def wait_up(url: str) -> None:
    for _ in range(100):
        try:
            httpx.get(url + "/healthz", timeout=1)
            return
        except httpx.TransportError:
            time.sleep(0.05)
    pytest.fail(f"{url} did not come up")


def test_run_serves_both_addresses_and_stops() -> None:
    d = build_deps(NODB, None)
    with serving([public_app(d), internal_app(d)]) as (urls, stopped):
        assert httpx.get(urls[0] + "/healthz").status_code == 200
        assert httpx.get(urls[1] + "/readyz").status_code == 200
        assert httpx.get(urls[0] + "/readyz").status_code == 404
    assert stopped.is_set()


def test_graceful_stop_finishes_a_request_in_flight() -> None:
    app = public_app(build_deps(NODB, None))
    started = threading.Event()

    @app.get("/slow")
    def slow() -> dict[str, str]:
        started.set()
        time.sleep(1)
        return {"done": "yes"}

    result: dict[str, int] = {}
    with serving([app]) as (urls, _):

        def call() -> None:
            result["status"] = httpx.get(urls[0] + "/slow", timeout=10).status_code

        t = threading.Thread(target=call)
        t.start()
        assert started.wait(5)
    t.join(10)
    assert result == {"status": 200}
    with pytest.raises(httpx.TransportError):
        httpx.get(urls[0] + "/healthz", timeout=1)


def test_bound_socket_name() -> None:
    s = listen("127.0.0.1:0")
    try:
        assert s.family == socket.AF_INET
    finally:
        s.close()

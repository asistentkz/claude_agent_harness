import ipaddress

from fastapi import Depends
from fastapi.testclient import TestClient
from starlette.requests import HTTPConnection

from app.httpkit.limiter import Limiter, by_ip
from app.httpkit.middleware import RequestID
from app.server import bare_app


class FakeClock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


def test_burst_then_refusal_then_refill() -> None:
    clock = FakeClock()
    lim = Limiter(60, 2, clock=clock)
    assert lim.allow("a")[1]
    assert lim.allow("a")[1]
    wait, ok = lim.allow("a")
    assert not ok
    assert 0 < wait <= 1
    clock.t += 1
    assert lim.allow("a")[1]


def test_keys_are_independent() -> None:
    lim = Limiter(1, 1, clock=FakeClock())
    assert lim.allow("a")[1]
    assert not lim.allow("a")[1]
    assert lim.allow("b")[1]


def test_rejects_before_the_handler_with_retry_after() -> None:
    lim = Limiter(1, 1)
    calls = []
    app = bare_app()

    @app.post("/x", dependencies=[Depends(lim.check)])
    def x() -> dict[str, bool]:
        calls.append(1)
        return {"ok": True}

    app.add_middleware(RequestID)
    c = TestClient(app)
    assert c.post("/x").status_code == 200
    r = c.post("/x", headers={"Accept": "application/json"})
    assert r.status_code == 429
    assert r.json()["error"] == "rate_limited"
    assert int(r.headers["retry-after"]) >= 1
    assert calls == [1]


def test_sweep_drops_idle_buckets() -> None:
    clock = FakeClock()
    lim = Limiter(60, 1, clock=clock)
    lim.allow("a")
    clock.t += 100
    lim.allow("b")
    lim.sweep(50)
    assert lim.size() == 1


def conn_with(ip: str) -> HTTPConnection:
    return HTTPConnection({"type": "http", "headers": [], "state": {"client_ip": ipaddress.ip_address(ip)}})


def test_by_ip_groups_ipv6_by_network() -> None:
    assert by_ip(conn_with("192.0.2.1")) == "192.0.2.1"
    assert by_ip(conn_with("2001:db8:1:2::1")) == by_ip(conn_with("2001:db8:1:2:ffff::9")) == "2001:db8:1:2::/64"
    assert by_ip(HTTPConnection({"type": "http", "headers": []})) == "invalid IP"

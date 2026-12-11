import json

from app.httpkit.health import Check, healthz, readyz


def test_healthz() -> None:
    res = healthz()
    assert res.status_code == 200
    assert json.loads(bytes(res.body)) == {"status": "ok"}


def test_readyz_ok_and_honest_503() -> None:
    def down() -> None:
        raise ConnectionError("db at 203.0.113.10 refused")

    ok = readyz([Check("db", lambda: None)])()
    assert ok.status_code == 200
    assert json.loads(bytes(ok.body)) == {"status": "ok", "failed": {}}
    bad = readyz([Check("cache", lambda: None), Check("db", down)])()
    assert bad.status_code == 503
    assert json.loads(bytes(bad.body)) == {"status": "unavailable", "failed": {"db": "unavailable"}}
    assert b"203.0.113.10" not in bytes(bad.body), "the error stays in the log"

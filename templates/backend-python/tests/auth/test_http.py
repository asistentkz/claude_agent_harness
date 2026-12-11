from typing import Annotated

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from starlette.requests import Request

from app.auth.http import (
    SessionDep,
    cookie_name,
    csrf,
    csrf_header,
    csrf_token,
    require_admin,
    require_user,
)
from app.auth.model import CSRF_FIELD, CSRF_HEADER, PRE_SESSION_TTL, SESSION_MAX_AGE, Current, Role
from app.auth.service import Service
from app.httpkit.middleware import PendingHeaders, RequestID
from app.server import bare_app
from tests.auth.fakes import Clock
from tests.auth.memstore import MemStore
from tests.support import GOOD_PW, make_service


def app_with(secure: bool = False) -> tuple[FastAPI, MemStore, Clock]:
    store, clock, _, svc = make_service(secure)
    app = bare_app()
    app.state.auth = svc

    @app.get("/token")
    def token(request: Request, _: SessionDep) -> dict[str, str]:
        return {"csrf": csrf_token(request)}

    @app.post("/form", dependencies=[Depends(csrf)])
    def form() -> dict[str, str]:
        return {"ok": "yes"}

    @app.post("/api/thing", dependencies=[Depends(csrf_header)])
    def api_thing() -> dict[str, str]:
        return {"ok": "yes"}

    @app.get("/me")
    def me(cur: Annotated[Current, Depends(require_user)]) -> dict[str, str]:
        return {"login": cur.user.login}

    @app.get("/admin")
    def admin(cur: Annotated[Current, Depends(require_admin)]) -> dict[str, str]:
        return {"login": cur.user.login}

    app.add_middleware(PendingHeaders)
    app.add_middleware(RequestID)
    return app, store, clock


def signed_in(app: FastAPI, login: str = "alice", role: Role = Role.USER) -> TestClient:
    svc: Service = app.state.auth
    svc.create_user(login, GOOD_PW, role)
    tok = svc.login(login, GOOD_PW, "192.0.2.1", "ua")
    c = TestClient(app, follow_redirects=False)
    c.cookies.set(cookie_name(svc), tok)
    return c


def test_cookie_names_follow_secure() -> None:
    _, _, _, plain = make_service(False)
    _, _, _, secure = make_service(True)
    assert cookie_name(plain) == "sid"
    assert cookie_name(secure) == "__Host-sid"


def test_pre_session_cookie_flags() -> None:
    app, _, _ = app_with(secure=True)
    r = TestClient(app, base_url="https://testserver").get("/token")
    cookie = r.headers["set-cookie"]
    assert cookie.startswith("__Host-csrf=")
    for flag in ("Path=/", "HttpOnly", "SameSite=Lax", "Secure", f"Max-Age={int(PRE_SESSION_TTL.total_seconds())}"):
        assert flag in cookie
    assert "Domain" not in cookie


def test_csrf_required_on_unsafe_methods() -> None:
    app, _, _ = app_with()
    c = TestClient(app)
    assert c.post("/form").status_code == 403
    assert c.post("/form", data={CSRF_FIELD: "forged"}).status_code == 403
    tok = c.get("/token").json()["csrf"]
    assert c.get("/token").json()["csrf"] == tok, "the pre-session token stays the same while valid"
    assert c.post("/form", data={CSRF_FIELD: tok}).status_code == 200
    assert c.post("/form", headers={CSRF_HEADER: tok}).status_code == 200


def test_csrf_answer_is_the_common_error_shape() -> None:
    app, _, _ = app_with()
    r = TestClient(app).post("/api/thing")
    assert r.status_code == 403
    assert r.json()["error"] == "forbidden"
    assert r.json()["request_id"] == r.headers["x-request-id"]


def test_csrf_token_is_bound_to_the_session() -> None:
    app, _, _ = app_with()
    c = signed_in(app)
    tok = c.get("/token").json()["csrf"]
    assert c.post("/api/thing", headers={CSRF_HEADER: tok}).status_code == 200
    assert TestClient(app).post("/api/thing", headers={CSRF_HEADER: tok}).status_code == 403


def test_pre_session_cookie_is_signed_and_expires() -> None:
    app, _, clock = app_with()
    c = TestClient(app)
    tok = c.get("/token").json()["csrf"]
    raw = c.cookies["csrf"]
    payload, _, sig = raw.rpartition(".")
    c.cookies.set("csrf", payload + "." + "0" * len(sig))
    assert c.post("/form", data={CSRF_FIELD: tok}).status_code == 403, "a forged signature"
    c.cookies.set("csrf", raw)
    clock.advance(PRE_SESSION_TTL)
    assert c.post("/form", data={CSRF_FIELD: tok}).status_code == 403, "expired after an hour"


def test_dead_session_cookie_is_cleared() -> None:
    app, _, _ = app_with()
    c = TestClient(app, follow_redirects=False)
    c.cookies.set("sid", "not-a-session")
    r = c.get("/me")
    assert r.status_code == 303
    assert r.headers["location"] == "/login"
    assert "sid=;" in r.headers["set-cookie"]
    assert "Max-Age=0" in r.headers["set-cookie"]


def test_session_pages_are_not_cached() -> None:
    app, _, _ = app_with()
    r = signed_in(app).get("/me")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(("role", "admin_status"), [(Role.USER, 403), (Role.ADMIN, 200)])
def test_require_user_and_admin(role: Role, admin_status: int) -> None:
    app, _, _ = app_with()
    c = signed_in(app, role=role)
    assert c.get("/me").json() == {"login": "alice"}
    assert c.get("/admin").status_code == admin_status


def test_require_user_answers_api_with_401_json() -> None:
    app, _, _ = app_with()
    r = TestClient(app).get("/me", headers={"Accept": "application/json"})
    assert r.status_code == 401
    assert set(r.json()) == {"error", "request_id"}


def test_session_cookie_lifetime() -> None:
    assert int(SESSION_MAX_AGE.total_seconds()) == 14 * 24 * 3600

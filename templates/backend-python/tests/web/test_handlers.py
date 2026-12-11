import re

from fastapi.testclient import TestClient
from httpx import Response

from app.auth.model import MAX_FAILURES, Role
from app.httpkit.limiter import Limiter
from tests.support import GOOD_PW, Site, make_site


def hidden_csrf(html: str) -> str:
    m = re.search(r'name="_csrf" value="([^"]*)"', html)
    assert m, "no _csrf field on the page"
    return m.group(1)


def login(c: TestClient, user: str, password: str) -> Response:
    tok = hidden_csrf(c.get("/login").text)
    r: Response = c.post("/login", data={"_csrf": tok, "login": user, "password": password})
    return r


def with_user(login_name: str = "alice") -> tuple[Site, TestClient]:
    s = make_site()
    s.svc.create_user(login_name, GOOD_PW, Role.USER)
    return s, s.client()


def test_login_page() -> None:
    r = make_site().client().get("/login")
    assert r.status_code == 200
    assert 'data-qa="screen_login"' in r.text
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["referrer-policy"] == "no-referrer"
    assert "csrf=" in r.headers["set-cookie"]


def test_login_without_csrf_is_forbidden() -> None:
    _, c = with_user()
    r = c.post("/login", data={"login": "alice", "password": GOOD_PW})
    assert r.status_code == 403
    assert 'data-qa="screen_error"' in r.text


def test_login_success_sets_a_session_and_goes_home() -> None:
    _, c = with_user()
    r = login(c, "alice", GOOD_PW)
    assert r.status_code == 303
    assert r.headers["location"] == "/"
    cookie = r.headers["set-cookie"]
    assert cookie.startswith("sid=")
    assert "HttpOnly" in cookie
    assert "SameSite=Lax" in cookie
    home = c.get("/")
    assert home.status_code == 200
    assert 'data-qa="home_user">alice<' in home.text


def test_home_needs_a_session() -> None:
    r = make_site().client().get("/")
    assert r.status_code == 303
    assert r.headers["location"] == "/login"


def test_failed_logins_look_the_same() -> None:
    _, c = with_user()
    wrong = login(c, "alice", "wrong password!!")
    unknown = login(c, "nobody-here", "wrong password!!")
    assert wrong.status_code == unknown.status_code == 401
    clean = [re.sub(r'value="[^"]*"', "", r.text) for r in (wrong, unknown)]
    assert clean[0] == clean[1]
    assert "nobody-here" not in unknown.text, "the login is not echoed back"


def test_blocked_login_answers_like_a_wrong_password_with_retry_after() -> None:
    _, c = with_user()
    for _ in range(MAX_FAILURES):
        assert login(c, "alice", "wrong password!!").status_code == 401
    r = login(c, "alice", GOOD_PW)
    assert r.status_code == 401
    assert int(r.headers["retry-after"]) > 0


def test_login_replaces_the_old_session() -> None:
    s, c = with_user()
    login(c, "alice", GOOD_PW)
    first = c.cookies["sid"]
    login(c, "alice", GOOD_PW)
    assert c.cookies["sid"] != first
    assert len(s.store.sessions) == 1


def test_logout() -> None:
    s, c = with_user()
    login(c, "alice", GOOD_PW)
    tok = hidden_csrf(c.get("/").text)
    r = c.post("/logout", data={"_csrf": tok})
    assert r.status_code == 303
    assert r.headers["location"] == "/login"
    assert s.store.sessions == {}
    assert c.get("/").status_code == 303


def test_logout_with_a_foreign_token_is_forbidden() -> None:
    s, c = with_user()
    login(c, "alice", GOOD_PW)
    other = make_site().client()
    foreign = hidden_csrf(other.get("/login").text)
    assert c.post("/logout", data={"_csrf": foreign}).status_code == 403
    assert len(s.store.sessions) == 1


def test_invite_flow() -> None:
    s = make_site()
    tok = s.svc.create_first_admin("boss")
    c = s.client()
    page = c.get(f"/invite/{tok}")
    assert page.status_code == 200
    assert 'data-qa="screen_set_password"' in page.text
    csrf = hidden_csrf(page.text)
    weak = c.post(f"/invite/{tok}", data={"_csrf": csrf, "password": "123"})
    assert weak.status_code == 422
    assert 'data-qa="set_password_error"' in weak.text
    ok = c.post(f"/invite/{tok}", data={"_csrf": csrf, "password": "Zelenyy-Kaktus-Na-Okne-7"})
    assert ok.status_code == 303
    assert ok.headers["location"] == "/login"
    again = c.post(f"/invite/{tok}", data={"_csrf": csrf, "password": "Zelenyy-Kaktus-Na-Okne-8"})
    assert again.status_code == 400
    assert login(c, "boss", "Zelenyy-Kaktus-Na-Okne-7").status_code == 303


def test_invite_post_without_csrf_is_forbidden() -> None:
    s = make_site()
    tok = s.svc.create_first_admin("boss")
    assert s.client().post(f"/invite/{tok}", data={"password": "Zelenyy-Kaktus-Na-Okne-7"}).status_code == 403


def test_no_self_registration() -> None:
    c = make_site().client()
    for path in ("/register", "/signup", "/users"):
        assert c.post(path, data={"login": "x", "password": GOOD_PW}).status_code in (404, 405), path
    assert c.get("/register").status_code == 404


def test_login_is_rate_limited() -> None:
    s = make_site(limit=Limiter(1, 2))
    c = s.client()
    statuses = [login(c, "x", "wrong password!!").status_code for _ in range(3)]
    assert statuses[:2] == [401, 401]
    assert statuses[2] == 429


def test_busy_hashing_answers_503_with_retry_after() -> None:
    s, c = with_user()
    s.hasher.busy = True
    r = login(c, "alice", GOOD_PW)
    assert r.status_code == 503
    assert r.headers["retry-after"] == "5"
    s.hasher.busy = False
    assert s.store.attempt("alice", "testclient").failed_count == 0


def test_big_form_is_refused() -> None:
    r = make_site().client().post("/login", data={"login": "x" * 20_000})
    assert r.status_code == 413


def test_static_is_mounted() -> None:
    assert make_site().client().get("/static/app.css").status_code == 200

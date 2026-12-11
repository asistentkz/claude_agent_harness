import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from jinja2 import TemplateSyntaxError
from starlette.requests import HTTPConnection

from app.auth.model import User
from app.server import bare_app
from app.web.render import WEB_DIR, Renderer, View

PAGES = WEB_DIR / "templates" / "pages"


def site(tmp_path: Path, pages: dict[str, str], layout: str | None = None) -> Path:
    (tmp_path / "templates" / "pages").mkdir(parents=True)
    (tmp_path / "static").mkdir()
    (tmp_path / "static" / "app.css").write_text("body{}", encoding="utf-8")
    (tmp_path / "templates" / "layout.html").write_text(
        layout or "<title>{% block title %}{% endblock %}</title>{% block content %}{% endblock %}", encoding="utf-8"
    )
    for name, body in pages.items():
        (tmp_path / "templates" / "pages" / f"{name}.html").write_text(body, encoding="utf-8")
    return tmp_path


def conn() -> HTTPConnection:
    return HTTPConnection({"type": "http", "method": "GET", "path": "/", "headers": [], "state": {}})


def test_render_escapes_by_default(tmp_path: Path) -> None:
    r = Renderer(site(tmp_path, {"p": '{% extends "layout.html" %}{% block content %}{{ error }}{% endblock %}'}))
    html = r.html("p", View(error="<script>alert(1)</script>"))
    assert "<script>" not in html
    assert "&lt;script&gt;" in html


def test_pages_are_isolated(tmp_path: Path) -> None:
    r = Renderer(
        site(
            tmp_path,
            {
                "a": '{% extends "layout.html" %}{% block content %}AAA{% endblock %}',
                "b": '{% extends "layout.html" %}{% block content %}BBB{% endblock %}',
            },
        )
    )
    assert "BBB" not in r.html("a", View())
    assert "AAA" not in r.html("b", View())
    assert r.pages() == ["a", "b"]


def test_render_failure_writes_nothing_but_a_500(tmp_path: Path) -> None:
    r = Renderer(
        site(tmp_path, {"p": '{% extends "layout.html" %}{% block content %}{{ data.missing }}{% endblock %}'})
    )
    res = r.render(conn(), 200, "p", View(data={}))
    assert res.status_code == 500
    assert b"internal" in res.body


def test_broken_template_stops_the_start(tmp_path: Path) -> None:
    with pytest.raises(TemplateSyntaxError):
        Renderer(site(tmp_path, {"p": "{% if %}"}))


def test_static_serves_files_without_listing_or_templates() -> None:
    app = bare_app()
    app.mount("/static", Renderer().static())
    c = TestClient(app)
    r = c.get("/static/app.css")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/css")
    for path in ("/static/", "/static/../templates/layout.html", "/static/%2e%2e/templates/layout.html"):
        assert c.get(path).status_code == 404, path


def test_real_pages_exist() -> None:
    assert Renderer().pages() == ["error", "home", "login", "set_password"]


@pytest.mark.parametrize("page", ["error", "home", "login", "set_password"])
def test_every_real_page_has_a_screen_marker_and_labels_on_controls(page: str) -> None:
    text = (PAGES / f"{page}.html").read_text(encoding="utf-8")
    assert f'data-qa="screen_{page}"' in text
    for tag in re.findall(r"<(?:button|a\s[^>]*href|input|select|textarea)\b[^>]*>", text):
        if 'type="hidden"' in tag:
            continue
        assert "data-qa=" in tag, tag


def test_login_page_fields() -> None:
    html = Renderer().html("login", View(csrf="tok123", error="Неверный логин или пароль"))
    for label in ("screen_login", "login_username", "login_password", "login_submit", "login_error"):
        assert f'data-qa="{label}"' in html
    assert 'name="_csrf" value="tok123"' in html
    assert 'action="/login"' in html


def test_set_password_page_fields() -> None:
    html = Renderer().html("set_password", View(csrf="tok"))
    for label in ("screen_set_password", "set_password_password", "set_password_submit"):
        assert f'data-qa="{label}"' in html
    assert 'minlength="12"' in html


def test_real_home_escapes_the_login() -> None:
    html = Renderer().html("home", View(user=User(login="<b>x</b>"), csrf="c"))
    assert "<b>x</b>" not in html
    assert "&lt;b&gt;x&lt;/b&gt;" in html


def test_error_page_has_the_request_id() -> None:
    c = HTTPConnection({"type": "http", "method": "GET", "path": "/", "headers": [], "state": {"request_id": "abc123"}})
    res = Renderer().error_page(c, 404)
    assert res is not None
    assert res.status_code == 404
    assert b'data-qa="error_request_id">abc123<' in res.body

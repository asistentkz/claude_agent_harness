"""Pages with Jinja2 (autoescape on) and the static files.

Every page extends layout.html; its blocks never leak into another page.
"""

from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from jinja2 import Environment, FileSystemLoader, StrictUndefined, TemplateError
from starlette.requests import HTTPConnection
from starlette.responses import HTMLResponse, Response
from starlette.staticfiles import StaticFiles

from app.auth.model import User
from app.httpkit.respond import fault, request_id

# backend/web: templates/ and static/
WEB_DIR = Path(__file__).resolve().parents[2] / "web"


@dataclass
class View:
    """What every page gets. Jinja2 escapes all of it."""

    user: User | None = None
    csrf: str = ""
    error: str = ""
    form: dict[str, str] = field(default_factory=dict)
    data: Any = None


@dataclass(frozen=True)
class ErrorView:
    """A title and a message for a person, and the request id to quote when asking for help."""

    status: int
    title: str
    message: str
    request_id: str


ERROR_TEXTS = {
    403: ("Нет доступа", "Действие не разрешено. Обновите страницу и попробуйте ещё раз."),
    404: ("Страница не найдена", "Такой страницы нет. Проверьте адрес."),
    413: ("Слишком большой запрос", "Отправленные данные слишком велики."),
    429: ("Слишком много попыток", "Подождите немного и попробуйте снова."),
    503: ("Сервис занят", "Сейчас слишком много запросов. Попробуйте через минуту."),
}


class Renderer:
    def __init__(self, root: Path = WEB_DIR) -> None:
        """Parses layout.html, partials/*.html and every pages/<name>.html now: a
        broken template stops the start instead of failing on the first visit."""
        templates = root / "templates"
        self.static_dir = root / "static"
        self.env = Environment(
            loader=FileSystemLoader(templates),
            autoescape=True,
            undefined=StrictUndefined,
            auto_reload=False,
        )
        self.env.get_template("layout.html")
        for partial in sorted((templates / "partials").glob("*.html")):
            self.env.get_template(f"partials/{partial.name}")
        names = sorted(p.stem for p in (templates / "pages").glob("*.html"))
        if not names:
            raise RuntimeError(f"web: no pages in {templates / 'pages'}")
        self._pages = {n: self.env.get_template(f"pages/{n}.html") for n in names}
        if not self.static_dir.is_dir():
            raise RuntimeError(f"web: no static folder {self.static_dir}")

    def pages(self) -> list[str]:
        return list(self._pages)

    def html(self, page: str, view: View) -> str:
        t = self._pages.get(page)
        if t is None:
            raise KeyError(f"web: no page {page!r}")
        return t.render(user=view.user, csrf=view.csrf, error=view.error, form=view.form, data=view.data)

    def render(
        self, conn: HTTPConnection, status: int, page: str, view: View, headers: Mapping[str, str] | None = None
    ) -> Response:
        """The whole page is rendered before anything is sent: a template error
        mid-page must not send half a page with a 200."""
        try:
            body = self.html(page, view)
        except (TemplateError, KeyError) as exc:
            return fault(conn, "render", exc)
        return HTMLResponse(body, status, headers=dict(headers or {}))

    def error_page(self, conn: HTTPConnection, status: int) -> Response | None:
        """pages/error.html for status; None means nothing was rendered and the caller answers JSON."""
        title, message = ERROR_TEXTS.get(status) or (
            ("Что-то пошло не так", "Ошибка на нашей стороне. Попробуйте позже.")
            if status >= 500
            else ("Запрос не выполнен", "Проверьте данные и попробуйте ещё раз.")
        )
        data = ErrorView(status=status, title=title, message=message, request_id=request_id(conn))
        try:
            return HTMLResponse(self.html("error", View(data=data)), status)
        except TemplateError, KeyError:
            return None

    def static(self) -> StaticFiles:
        """/static/<file> from static/ only: no listings, and templates are not files to download."""
        return StaticFiles(directory=self.static_dir, html=False, follow_symlink=False)

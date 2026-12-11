"""The sign-in pages. There is no sign-up: accounts come only from an admin's
invitation (guides/auth.md)."""

import math
from typing import Annotated

from fastapi import APIRouter, Depends, Form
from starlette.requests import Request
from starlette.responses import RedirectResponse, Response

from app import logs
from app.auth.http import (
    SessionDep,
    clear_session_cookie,
    cookie_name,
    csrf,
    csrf_token,
    require_user,
    service,
    set_session_cookie,
)
from app.auth.model import (
    BlockedError,
    BusyError,
    Current,
    InvalidCredentialsError,
    InvalidTokenError,
    WeakPasswordError,
)
from app.httpkit.limiter import Limiter
from app.httpkit.middleware import add_header, client_addr
from app.httpkit.respond import fault, reject
from app.web.render import Renderer, View

MSG_SIGN_IN_FAILED = "Неверный логин или пароль"
MSG_BAD_LINK = "Ссылка недействительна или устарела. Попросите администратора выдать новую."
MSG_RULES_NOT_MET = "Пароль не подходит: от 12 до 128 символов, не из списка частых и не совпадает с логином."

FormStr = Annotated[str, Form()]


def private(request: Request) -> None:
    """Pages with sessions, CSRF tokens or a token in the path must not be
    cached or leak the address through Referer."""
    add_header(request, "Cache-Control", "no-store")
    add_header(request, "Referrer-Policy", "no-referrer")


def busy(request: Request) -> Response:
    """Password hashing has no free slot: a retry soon will likely pass, so it is
    a refusal with Retry-After, not a fault."""
    return reject(request, 503, "busy", headers={"Retry-After": "5"})


def client_ip(request: Request) -> str:
    """The address resolved by ClientIP, else the direct peer."""
    if (ip := client_addr(request)) is not None:
        return str(ip)
    return request.client.host if request.client else ""


def router(pages: Renderer, limit: Limiter | None) -> APIRouter:
    """limit guards the POSTs that check a password or a link, per client address; None means no limit (tests)."""
    limited = [Depends(limit.check)] if limit is not None else []
    r = APIRouter(dependencies=[Depends(private)])

    @r.get("/login")
    def login_page(request: Request, _: SessionDep) -> Response:
        return pages.render(request, 200, "login", View(csrf=csrf_token(request)))

    @r.post("/login", dependencies=[*limited, Depends(csrf)])
    def sign_in(request: Request, login: FormStr = "", password: FormStr = "") -> Response:
        """Every refusal gets the same page and code; a block only adds
        Retry-After. The login is not echoed back."""
        svc = service(request)
        try:
            tok = svc.login(login, password, client_ip(request), request.headers.get("user-agent", ""))
        except InvalidCredentialsError as exc:
            headers = (
                {"Retry-After": str(math.ceil(exc.retry_after.total_seconds()))}
                if isinstance(exc, BlockedError)
                else {}
            )
            view = View(csrf=csrf_token(request), error=MSG_SIGN_IN_FAILED)
            return pages.render(request, 401, "login", view, headers=headers)
        except BusyError:
            return busy(request)
        except Exception as exc:
            return fault(request, "login", exc)
        # A new session every time; the one the browser had is closed, so a
        # planted session id is worthless after sign-in.
        if old := request.cookies.get(cookie_name(svc)):
            try:
                svc.logout(old)
            except Exception as exc:
                logs.warn("old session not closed", err=f"{type(exc).__name__}")
        set_session_cookie(request, svc, tok)
        return RedirectResponse("/", 303)

    @r.post("/logout", dependencies=[Depends(csrf)])
    def sign_out(request: Request) -> Response:
        svc = service(request)
        if old := request.cookies.get(cookie_name(svc)):
            try:
                svc.logout(old)
            except Exception as exc:
                return fault(request, "logout", exc)
        clear_session_cookie(request, svc)
        return RedirectResponse("/login", 303)

    @r.get("/invite/{token}")
    def invite_page(request: Request, token: str, _: SessionDep) -> Response:
        return pages.render(request, 200, "set_password", View(csrf=csrf_token(request)))

    @r.post("/invite/{token}", dependencies=[*limited, Depends(csrf)])
    def set_password(request: Request, token: str, password: FormStr = "") -> Response:
        """Invite and reset links alike. Unknown, used and expired links get one answer."""
        try:
            service(request).set_password_with_token(token, password)
        except WeakPasswordError:
            return pages.render(request, 422, "set_password", View(csrf=csrf_token(request), error=MSG_RULES_NOT_MET))
        except InvalidTokenError:
            return pages.render(request, 400, "set_password", View(csrf=csrf_token(request), error=MSG_BAD_LINK))
        except BusyError:
            return busy(request)
        except Exception as exc:
            return fault(request, "set_password", exc)
        return RedirectResponse("/login", 303)

    @r.get("/")
    def home(request: Request, cur: Annotated[Current, Depends(require_user)]) -> Response:
        return pages.render(request, 200, "home", View(user=cur.user, csrf=cur.session.csrf_token))

    return r

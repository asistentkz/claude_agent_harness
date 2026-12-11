"""Sign-in over HTTP: session cookie, CSRF, require_user / require_admin as FastAPI dependencies.

The service lives in app.state.auth (None without a database). Cookies and
headers go through add_header, so they reach whatever response the request
ends with: a page, a redirect or an error raised by a dependency.

Protected routes:
    @router.post("/api/items", dependencies=[Depends(csrf_header)])
    def create_item(cur: Annotated[Current, Depends(require_user)]) -> ...
"""

import datetime as dt
import hashlib
import hmac
from typing import Annotated

from fastapi import Depends, Form
from starlette.requests import HTTPConnection, Request

from app.auth.model import (
    CSRF_FIELD,
    CSRF_HEADER,
    PRE_SESSION_TTL,
    SESSION_MAX_AGE,
    Current,
    NoSessionError,
    Role,
)
from app.auth.service import Service, new_token
from app.httpkit.middleware import add_header
from app.httpkit.respond import Fault, Rejection, SeeOther, wants_json

_SAFE_METHODS = ("GET", "HEAD", "OPTIONS")


def service(conn: HTTPConnection) -> Service:
    svc = getattr(conn.app.state, "auth", None)
    if not isinstance(svc, Service):
        raise Rejection(404, "not_found")
    return svc


def cookie_name(svc: Service) -> str:
    """'__Host-sid' with Secure: the prefix makes the browser refuse the cookie
    from plain http or with a Domain, so a sibling subdomain cannot plant a session."""
    return "__Host-sid" if svc.secure else "sid"


def _pre_cookie_name(svc: Service) -> str:
    return "__Host-csrf" if svc.secure else "csrf"


def _cookie(svc: Service, name: str, value: str, max_age: int) -> str:
    out = f"{name}={value}; Path=/; Max-Age={max_age}; HttpOnly; SameSite=Lax"
    return out + "; Secure" if svc.secure else out


def set_session_cookie(conn: HTTPConnection, svc: Service, token: str) -> None:
    add_header(conn, "Set-Cookie", _cookie(svc, cookie_name(svc), token, int(SESSION_MAX_AGE.total_seconds())))


def clear_session_cookie(conn: HTTPConnection, svc: Service) -> None:
    add_header(conn, "Set-Cookie", _cookie(svc, cookie_name(svc), "", 0))


def current(conn: HTTPConnection) -> Current | None:
    """The signed-in user put there by session(); None for an anonymous request."""
    cur = conn.scope.get("state", {}).get("current")
    return cur if isinstance(cur, Current) else None


def session(request: Request) -> Current | None:
    """Resolve the session cookie. A dead cookie is cleared and the request goes
    on as anonymous; a store failure is an honest 500, not a silent sign-out."""
    svc = service(request)
    token = request.cookies.get(cookie_name(svc), "")
    if not token:
        return None
    try:
        cur = svc.authenticate(token)
    except NoSessionError:
        clear_session_cookie(request, svc)
        return None
    except Exception as exc:
        raise Fault("auth_session", exc) from exc
    add_header(request, "Cache-Control", "no-store")
    request.scope.setdefault("state", {})["current"] = cur
    return cur


SessionDep = Annotated[Current | None, Depends(session)]


def _sign(svc: Service, payload: str) -> str:
    return hmac.new(svc.secret, b"pre-session-csrf\x00" + payload.encode(), hashlib.sha256).hexdigest()


def _pre_session_token(conn: HTTPConnection, svc: Service) -> str:
    """The pre-session cookie: token.expiry.signature; '' when missing, forged or expired."""
    payload, _, sig = conn.cookies.get(_pre_cookie_name(svc), "").rpartition(".")
    if not payload or not hmac.compare_digest(sig.encode(), _sign(svc, payload).encode()):
        return ""
    tok, _, exp = payload.partition(".")
    if not tok or not exp.isdigit() or len(exp) > 12 or svc.now() >= dt.datetime.fromtimestamp(int(exp), dt.UTC):
        return ""
    return tok


def csrf_token(conn: HTTPConnection) -> str:
    """The token a page puts into its forms (field _csrf). An anonymous visitor
    gets a pre-session token in a signed cookie; it stays the same while valid,
    so two open forms do not break each other."""
    if (cur := current(conn)) is not None:
        return cur.session.csrf_token
    svc = service(conn)
    if tok := _pre_session_token(conn, svc):
        return tok
    tok = new_token()
    exp = str(int((svc.now() + PRE_SESSION_TTL).timestamp()))
    value = f"{tok}.{exp}.{_sign(svc, f'{tok}.{exp}')}"
    add_header(conn, "Set-Cookie", _cookie(svc, _pre_cookie_name(svc), value, int(PRE_SESSION_TTL.total_seconds())))
    return tok


def _check_csrf(request: Request, cur: Current | None, got: str) -> None:
    if request.method in _SAFE_METHODS:
        return
    want = cur.session.csrf_token if cur is not None else _pre_session_token(request, service(request))
    if not want or not got or not hmac.compare_digest(got.encode(), want.encode()):
        raise Rejection(403, "forbidden")


def csrf(request: Request, cur: SessionDep, form_token: Annotated[str, Form(alias=CSRF_FIELD)] = "") -> None:
    """Every method except GET, HEAD and OPTIONS needs the token: the session's
    for a signed-in user, the signed pre-session one for an anonymous form.
    SameSite=Lax is a second line, not this. For forms (field _csrf) or the header."""
    _check_csrf(request, cur, request.headers.get(CSRF_HEADER, "") or form_token)


def csrf_header(request: Request, cur: SessionDep) -> None:
    """CSRF for a JSON API: only the X-CSRF-Token header (a JSON body has no form field)."""
    _check_csrf(request, cur, request.headers.get(CSRF_HEADER, ""))


def require_user(request: Request, cur: SessionDep) -> Current:
    """An anonymous browser goes to the sign-in page; an API call gets 401 in
    the common error shape, since a redirect to an HTML page means nothing to a script."""
    if cur is None:
        if wants_json(request):
            raise Rejection(401, "unauthorized")
        raise SeeOther("/login")
    return cur


def require_admin(cur: Annotated[Current, Depends(require_user)]) -> Current:
    """The role is checked on the server; a hidden button is no guard."""
    if cur.user.role != Role.ADMIN:
        raise Rejection(403, "forbidden")
    return cur

"""ASGI middleware: request id, honest 500 on a crash, security headers, client address, body limit.

Pure ASGI, not BaseHTTPMiddleware: no extra task per request and the response
streams through untouched.
"""

import ipaddress
import secrets
from collections.abc import Sequence
from typing import Any

from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException
from starlette.requests import HTTPConnection, Request
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import logs
from app.httpkit.respond import fault, reject

type IPAddress = ipaddress.IPv4Address | ipaddress.IPv6Address
type Network = ipaddress.IPv4Network | ipaddress.IPv6Network

CSP = (
    "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; "
    "form-action 'self'; frame-ancestors 'none'"
)


def _state(scope: Scope) -> dict[str, Any]:
    state: dict[str, Any] = scope.setdefault("state", {})
    return state


class RequestID:
    """Every request gets an id for the logs and the error body. An incoming
    X-Request-Id is not trusted: a client could plant one to mix its requests
    into someone else's log trail."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        rid = secrets.token_hex(8)
        _state(scope)["request_id"] = rid

        async def send_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)["X-Request-Id"] = rid
            await send(message)

        await self.app(scope, receive, send_id)


def add_header(conn: HTTPConnection, name: str, value: str) -> None:
    """A header for whatever response this request ends with: a page, a redirect
    or an error raised from a dependency. Set-Cookie adds up; others replace."""
    pending: list[tuple[str, str]] = _state(conn.scope).setdefault("pending_headers", [])
    pending.append((name, value))


class PendingHeaders:
    """Applies add_header() to the response."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_pending(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in _state(scope).get("pending_headers", []):
                    if name.lower() == "set-cookie":
                        headers.append(name, value)
                    else:
                        headers[name] = value
            await send(message)

        await self.app(scope, receive, send_pending)


class Recover:
    """A crash in a handler becomes an honest 500, never a 200. The stack goes
    to the log: without it the error names no line."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def send_tracked(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, send_tracked)
        except Exception as exc:
            if started:
                # Half a response is already out: the connection is cut, the log keeps the cause.
                logs.error("crash after the response started", exc_info=exc, err=f"{type(exc).__name__}: {exc}")
                raise
            await fault(Request(scope), "panic", exc)(scope, receive, send)


class SecurityHeaders:
    """No MIME sniffing, no framing (clickjacking), no Referer (invite links
    carry a token in the path), and a CSP that allows only own scripts and
    styles, so injected markup cannot run. secure (served over https) adds
    HSTS: the browser then never tries plain http, where a cookie could be stripped."""

    def __init__(self, app: ASGIApp, secure: bool) -> None:
        self.app = app
        self.secure = secure

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                h = MutableHeaders(scope=message)
                h["X-Content-Type-Options"] = "nosniff"
                h["Referrer-Policy"] = "no-referrer"
                h["X-Frame-Options"] = "DENY"
                h["Content-Security-Policy"] = CSP
                if self.secure:
                    h["Strict-Transport-Security"] = "max-age=31536000"
            await send(message)

        await self.app(scope, receive, send_headers)


def _ip(value: str) -> IPAddress | None:
    try:
        ip = ipaddress.ip_address(value.strip().removeprefix("[").removesuffix("]"))
    except ValueError:
        return None
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return ip.ipv4_mapped
    return ip


class ClientIP:
    """Resolves the caller's address. X-Forwarded-For is read only when the
    direct peer is a trusted proxy, and then from the right: the left part is
    whatever the client chose to send. Every header line counts, in order.

    nginx passes the address on with
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    """

    def __init__(self, app: ASGIApp, trusted: Sequence[Network]) -> None:
        self.app = app
        self.trusted = tuple(trusted)

    def _trusted(self, ip: IPAddress) -> bool:
        return any(ip.version == n.version and ip in n for n in self.trusted)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        peer = scope.get("client")
        ip = _ip(peer[0]) if peer else None
        if ip is not None and self._trusted(ip):
            lines = [v.decode("latin-1") for k, v in scope.get("headers", []) if k.lower() == b"x-forwarded-for"]
            for hop in reversed(",".join(lines).split(",")):
                parsed = _ip(hop)
                if parsed is None:
                    break
                ip = parsed
                if not self._trusted(ip):
                    break
        _state(scope)["client_ip"] = ip
        await self.app(scope, receive, send)


def client_addr(conn: HTTPConnection) -> IPAddress | None:
    """The address ClientIP resolved; None without ClientIP."""
    ip = conn.scope.get("state", {}).get("client_ip")
    return ip if isinstance(ip, ipaddress.IPv4Address | ipaddress.IPv6Address) else None


class LimitBody:
    """Caps the request body: limits are (path prefix, bytes), first match wins,
    else default. A sign-in form is a few hundred bytes; anything bigger is not one."""

    def __init__(self, app: ASGIApp, default: int, limits: Sequence[tuple[str, int]] = ()) -> None:
        self.app = app
        self.default = default
        self.limits = tuple(limits)

    def _limit(self, path: str) -> int:
        return next((n for prefix, n in self.limits if path.startswith(prefix)), self.default)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit = self._limit(scope.get("path", ""))
        conn = HTTPConnection(scope)
        declared = conn.headers.get("content-length", "")
        if declared.isdigit() and int(declared) > limit:
            await reject(conn, 413, "too_large")(scope, receive, send)
            return
        seen = 0

        async def receive_capped() -> Message:
            nonlocal seen
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > limit:
                    raise HTTPException(413)
            return message

        await self.app(scope, receive_capped, send)

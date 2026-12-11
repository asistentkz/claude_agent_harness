"""Routes and the two HTTP servers in one event loop, with a graceful stop.

The public server serves the pages and the API (the reverse proxy publishes
it); the internal one serves /readyz and /metrics on a loopback address.
"""

import asyncio
import contextlib
import signal
import socket
import sys
from collections.abc import Iterator, Sequence

import uvicorn
from fastapi import APIRouter, FastAPI
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException
from starlette.requests import Request
from starlette.responses import RedirectResponse, Response
from starlette.types import ASGIApp

from app import logs
from app.deps import Deps
from app.httpkit.health import healthz, readyz
from app.httpkit.metrics import Measure, metrics
from app.httpkit.middleware import ClientIP, LimitBody, PendingHeaders, Recover, RequestID, SecurityHeaders
from app.httpkit.respond import Fault, Rejection, SeeOther, fault, reject
from app.settings import split_addr
from app.web.handlers import router as web_router

# A sign-in form is a few hundred bytes; the API takes more. An endpoint that
# parses heavy input caps it again, tighter, before any expensive work.
MAX_FORM_BODY = 16 << 10
MAX_API_BODY = 64 << 10

# How long requests in flight may finish after SIGTERM. Docker waits 10 s by
# default: run the container with --stop-timeout 30.
SHUTDOWN_GRACE = 20

_CODES = {400: "bad_request", 404: "not_found", 405: "method_not_allowed", 413: "too_large", 422: "invalid"}


def _install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(Rejection)
    async def on_rejection(request: Request, exc: Rejection) -> Response:
        return reject(request, exc.status, exc.code, exc.message, exc.headers)

    @app.exception_handler(SeeOther)
    async def on_see_other(request: Request, exc: SeeOther) -> Response:
        return RedirectResponse(exc.location, 303)

    @app.exception_handler(Fault)
    async def on_fault(request: Request, exc: Fault) -> Response:
        return fault(request, exc.cls, exc.cause)

    @app.exception_handler(HTTPException)
    async def on_http(request: Request, exc: HTTPException) -> Response:
        return reject(request, exc.status_code, _CODES.get(exc.status_code, "error"), headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def on_invalid(request: Request, exc: RequestValidationError) -> Response:
        return reject(request, 422, "invalid")


def bare_app() -> FastAPI:
    # No /docs, /redoc or /openapi.json: a map of every route is no business of the outside world.
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    _install_error_handlers(app)
    return app


def public_app(d: Deps) -> FastAPI:
    """The pages and the API: the only part the reverse proxy publishes."""
    app = bare_app()
    app.state.auth = d.auth
    app.state.error_page = d.pages.error_page if d.pages is not None else None

    app.add_api_route("/healthz", healthz, methods=["GET"])
    if d.auth is not None and d.pages is not None:
        app.include_router(web_router(d.pages, d.ip_limit))

    # The product's API goes here. Every open or heavy endpoint goes behind a
    # limiter, checked before any expensive work; signed-in endpoints use the
    # dependencies of app.auth.http:
    #
    #   @api.post("/items", dependencies=[Depends(csrf_header)])
    #   def create_item(cur: Annotated[Current, Depends(require_user)]) -> ...
    api = APIRouter(prefix="/api")
    app.include_router(api)

    if d.pages is not None:
        app.mount("/static", d.pages.static(), name="static")

    # Added innermost first: RequestID is the outermost layer.
    app.add_middleware(LimitBody, default=MAX_FORM_BODY, limits=[("/api/", MAX_API_BODY)])
    app.add_middleware(PendingHeaders)
    app.add_middleware(ClientIP, trusted=d.config.trusted_proxies)
    app.add_middleware(SecurityHeaders, secure=d.config.secure_cookies())
    app.add_middleware(Recover)
    app.add_middleware(Measure)
    app.add_middleware(RequestID)
    return app


def internal_app(d: Deps) -> FastAPI:
    """What only the host and monitoring may see: readiness (it queries the
    database) and metrics (routes, fault counts), on a separate loopback address."""
    app = bare_app()
    app.add_api_route("/healthz", healthz, methods=["GET"])
    app.add_api_route("/readyz", readyz(d.checks), methods=["GET"])
    app.add_api_route("/metrics", metrics, methods=["GET"])
    app.add_middleware(Recover)
    app.add_middleware(RequestID)
    return app


class ServerError(Exception):
    pass


def listen(addr: str) -> socket.socket:
    """Bind before serving: a taken port stops the start with a clear message."""
    host, port = split_addr(addr)
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    sock = socket.socket(family, socket.SOCK_STREAM)
    try:
        if sys.platform != "win32":
            # Restart right after a stop; on Windows the same flag lets two servers share a port.
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((host, port))
    except OSError as exc:
        sock.close()
        raise ServerError(f"server: listen {addr}: {exc.strerror or exc}") from None
    sock.set_inheritable(False)
    return sock


class _Server(uvicorn.Server):
    @contextlib.contextmanager
    def capture_signals(self) -> Iterator[None]:
        # One stop for both servers: run() handles the signals.
        yield


def _uvicorn(app: ASGIApp, grace: float) -> _Server:
    return _Server(
        uvicorn.Config(
            app,
            log_config=None,  # our JSON handler on the root logger writes uvicorn's messages too
            access_log=False,
            lifespan="off",
            proxy_headers=False,  # the client address is resolved by ClientIP, from trusted proxies only
            server_header=False,
            timeout_graceful_shutdown=int(grace),
        )
    )


async def run(listeners: Sequence[tuple[socket.socket, ASGIApp]], grace: float, stop: asyncio.Event) -> None:
    """Serve every app until stop is set, then stop taking new requests and wait
    up to grace seconds for the ones in flight: a deploy must not cut off a
    request that is saving data. If one server fails, the others stop too."""
    servers = [_uvicorn(app, grace) for _, app in listeners]
    tasks = [asyncio.create_task(s.serve(sockets=[sock])) for s, (sock, _) in zip(servers, listeners, strict=True)]
    for sock, _ in listeners:
        logs.info("server started", addr=_name(sock))
    waiter = asyncio.create_task(stop.wait())
    try:
        await asyncio.wait([*tasks, waiter], return_when=asyncio.FIRST_COMPLETED)
        logs.info("server stopping, waiting for requests in flight", grace=grace)
    finally:
        for s in servers:
            s.should_exit = True
        results = await asyncio.gather(*tasks, return_exceptions=True)
        waiter.cancel()
        for sock, _ in listeners:
            sock.close()
    for r in results:
        if isinstance(r, BaseException):
            raise ServerError(f"server: {type(r).__name__}: {r}") from r
    if not stop.is_set():
        raise ServerError("server: a server stopped on its own")


def _name(sock: socket.socket) -> str:
    host, port = sock.getsockname()[:2]
    return f"[{host}]:{port}" if ":" in host else f"{host}:{port}"


def stop_on_signals(stop: asyncio.Event) -> None:
    """SIGTERM (Docker, systemd), Ctrl+C and Ctrl+Break (Windows) set stop."""
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM, getattr(signal, "SIGBREAK", None)):
        if sig is None:
            continue
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:  # the Windows event loop has no add_signal_handler
            signal.signal(sig, lambda *_: loop.call_soon_threadsafe(stop.set))

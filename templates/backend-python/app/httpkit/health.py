"""/healthz says the process is alive; /readyz says it can do its work."""

from collections.abc import Callable
from dataclasses import dataclass

from starlette.responses import Response

from app import logs
from app.httpkit.respond import json_response


@dataclass(frozen=True)
class Check:
    """One dependency the service needs to do its work; run raises when it is down."""

    name: str
    run: Callable[[], None]


def healthz() -> Response:
    """No database: a slow database must not get a healthy process restarted."""
    return json_response(200, {"status": "ok"})


def readyz(checks: list[Check]) -> Callable[[], Response]:
    """Runs every check and answers an honest 503 when one fails. Served on the
    internal address only: from outside it would be an unlimited way to load
    the database. The error stays in the log."""

    def handler() -> Response:
        failed: dict[str, str] = {}
        for c in checks:
            try:
                c.run()
            except Exception as exc:
                failed[c.name] = "unavailable"
                logs.warn("readiness check failed", check=c.name, err=f"{type(exc).__name__}: {exc}")
        status = 503 if failed else 200
        return json_response(status, {"status": "unavailable" if failed else "ok", "failed": failed})

    return handler

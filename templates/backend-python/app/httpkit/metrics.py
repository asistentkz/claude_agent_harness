"""Metrics in the Prometheus text format, written by hand.

The metrics are few: a client library would bring more code than the service has.
Served on the internal address only: route names and fault counts are no
business of the outside world.
"""

import threading
import time
from dataclasses import dataclass, field

from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

DURATION_BUCKETS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0)
CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8"


@dataclass
class _Histogram:
    counts: list[int] = field(default_factory=lambda: [0] * len(DURATION_BUCKETS))  # per bucket, not cumulative
    total: int = 0
    sum: float = 0.0


_lock = threading.Lock()
_faults: dict[str, int] = {}
_durations: dict[tuple[str, str], _Histogram] = {}


def count_fault(cls: str) -> None:
    """Bump the fault counter for one class; the caller logs."""
    with _lock:
        _faults[cls] = _faults.get(cls, 0) + 1


def fault_count(cls: str) -> int:
    with _lock:
        return _faults.get(cls, 0)


def observe(route: str, status: str, seconds: float) -> None:
    with _lock:
        h = _durations.setdefault((route, status), _Histogram())
        for i, le in enumerate(DURATION_BUCKETS):
            if seconds <= le:
                h.counts[i] += 1
                break
        h.sum += seconds
        h.total += 1


def _label(s: str) -> str:
    return s.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")


def _num(v: float) -> str:
    s = repr(float(v))
    return s.removesuffix(".0")


def render() -> str:
    out = ["# HELP app_faults_total Server faults by class.", "# TYPE app_faults_total counter"]
    name = "app_http_request_duration_seconds"
    with _lock:
        out += [f'app_faults_total{{class="{_label(c)}"}} {n}' for c, n in sorted(_faults.items())]
        out += [f"# HELP {name} Request duration by route pattern and status.", f"# TYPE {name} histogram"]
        for (route, status), h in sorted(_durations.items()):
            labels = f'route="{_label(route)}",status="{_label(status)}"'
            cum = 0
            for le, n in zip(DURATION_BUCKETS, h.counts, strict=True):
                cum += n
                out.append(f'{name}_bucket{{{labels},le="{_num(le)}"}} {cum}')
            out.append(f'{name}_bucket{{{labels},le="+Inf"}} {h.total}')
            out.append(f"{name}_sum{{{labels}}} {_num(h.sum)}")
            out.append(f"{name}_count{{{labels}}} {h.total}")
    out += ["# HELP process_threads Number of threads.", "# TYPE process_threads gauge"]
    out.append(f"process_threads {threading.active_count()}")
    return "\n".join(out) + "\n"


def metrics() -> Response:
    return Response(render(), headers={"content-type": CONTENT_TYPE})


def route_of(scope: Scope) -> str:
    """The route template (/invite/{token}), never the raw path: a path may carry a token."""
    path = getattr(scope.get("route"), "path", None)
    if isinstance(path, str) and path:
        return path
    # A mount (/static) sets root_path to its own prefix instead of a route.
    root = scope.get("root_path", "")
    return f"{root}/{{path}}" if isinstance(root, str) and root else "unmatched"


class Measure:
    """Records duration by route template: raw paths carry ids and tokens and blow up the label set."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        start = time.perf_counter()
        status = 500

        async def send_status(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_status)
        finally:
            observe(route_of(scope), str(status), time.perf_counter() - start)

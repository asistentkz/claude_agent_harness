"""Token bucket per key, checked before the handler: a caller over the limit
costs nothing but a dictionary lookup."""

import ipaddress
import math
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass

from starlette.requests import HTTPConnection, Request

from app.httpkit.middleware import client_addr
from app.httpkit.respond import Rejection


def by_ip(conn: HTTPConnection) -> str:
    """The resolved client address (needs ClientIP). An IPv6 client owns a whole
    /64, so the key is the /64. An office or a mobile operator puts many people
    behind one address: keep IP limits for anonymous addresses, with room for a
    whole team, and limit signed-in calls per user."""
    ip = client_addr(conn)
    if ip is None:
        return "invalid IP"
    if isinstance(ip, ipaddress.IPv6Address):
        return str(ipaddress.IPv6Network((ip, 64), strict=False))
    return str(ip)


@dataclass
class _Bucket:
    tokens: float
    last: float


class Limiter:
    def __init__(
        self,
        per_minute: float,
        burst: int,
        key: Callable[[HTTPConnection], str] = by_ip,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """per_minute requests on average, burst at once."""
        self.rate = per_minute / 60
        self.burst = burst
        self.key = key
        self.clock = clock
        self._lock = threading.Lock()
        self._buckets: dict[str, _Bucket] = {}

    def allow(self, key: str) -> tuple[float, bool]:
        """Take a token, or say how many seconds to wait."""
        now = self.clock()
        with self._lock:
            b = self._buckets.get(key)
            if b is None:
                b = self._buckets[key] = _Bucket(tokens=float(self.burst), last=now)
            b.tokens = min(float(self.burst), b.tokens + (now - b.last) * self.rate)
            b.last = now
            if b.tokens >= 1:
                b.tokens -= 1
                return 0.0, True
            return ((1 - b.tokens) / self.rate if self.rate > 0 else 60.0), False

    def check(self, request: Request) -> None:
        """FastAPI dependency: Depends(limiter.check) on every open or heavy route."""
        wait, ok = self.allow(self.key(request))
        if not ok:
            raise Rejection(429, "rate_limited", headers={"Retry-After": str(math.floor(wait) + 1)})

    def sweep(self, idle: float) -> None:
        """Drop buckets idle longer than idle seconds; a background job runs it
        so the dictionary does not grow with every address ever seen."""
        cutoff = self.clock() - idle
        with self._lock:
            for k in [k for k, b in self._buckets.items() if b.last < cutoff]:
                del self._buckets[k]

    def size(self) -> int:
        """Buckets kept now."""
        with self._lock:
            return len(self._buckets)

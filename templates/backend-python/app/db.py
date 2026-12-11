"""The service's own PostgreSQL: one pool with an explicit size, a readiness ping, advisory locks."""

import re
from collections.abc import Callable

from sqlalchemy import Engine, create_engine, text
from sqlalchemy.engine import make_url


class DBError(Exception):
    pass


_SCHEMES = ("postgres://", "postgresql://", "postgresql+psycopg://")


def sqlalchemy_url(url: str) -> str:
    """One libpq URI for every stack (postgres://...?sslmode=disable) -> the psycopg driver of SQLAlchemy."""
    for scheme in _SCHEMES:
        if url.startswith(scheme):
            return "postgresql+psycopg://" + url[len(scheme) :]
    raise DBError("db: DATABASE_URL: want a postgres:// connection string")


def open_engine(url: str, max_conns: int, *, statement_timeout_ms: int | None = None) -> Engine:
    """The pool size is explicit (no overflow): under a burst requests wait for a
    connection instead of opening hundreds. The pool connects lazily: a database
    that is down shows in /readyz, not as a crash at start. statement_timeout_ms
    cancels a slow query in the database instead of letting it hold a connection."""
    try:
        sa_url = make_url(sqlalchemy_url(url))
    except DBError:
        raise
    except Exception as exc:
        raise DBError("db: parse DATABASE_URL: " + redact(str(exc), url)) from None
    connect_args: dict[str, object] = {}
    if "connect_timeout" not in sa_url.query:
        connect_args["connect_timeout"] = 5
    if statement_timeout_ms and "options" not in sa_url.query:
        connect_args["options"] = f"-c statement_timeout={statement_timeout_ms}"
    return create_engine(
        sa_url,
        pool_size=max_conns,
        max_overflow=0,
        pool_timeout=10,
        pool_recycle=300,
        pool_pre_ping=True,
        # SQL errors otherwise print the bound values: password hashes, tokens, logins.
        hide_parameters=True,
        connect_args=connect_args,
    )


_PASSWORD_KV = re.compile(r"(?i)(password\s*=\s*)('[^']*'|\S+)")


def redact(msg: str, url: str) -> str:
    """Hide the password of url in msg: parse errors quote the connection string, and errors end up in logs."""
    if "://" in url:
        rest = url.split("://", 1)[1]
        rest = re.split(r"[/?]", rest, maxsplit=1)[0]
        if "@" in rest:
            userinfo = rest.rsplit("@", 1)[0]
            if ":" in userinfo:
                password = userinfo.split(":", 1)[1]
                if password:
                    msg = msg.replace(password, "xxxxx")
    return _PASSWORD_KV.sub(r"\1xxxxx", msg)


def ping(engine: Engine) -> Callable[[], None]:
    """The readiness check."""

    def run() -> None:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))

    return run


def exclusive(engine: Engine, lock: int, fn: Callable[[], None]) -> bool:
    """Run fn only if no other process holds lock; report whether it ran.
    Background jobs use it so a second instance or an overlapping tick does
    not run the same job twice."""
    with engine.connect() as conn:
        got = conn.execute(text("SELECT pg_try_advisory_lock(:k)"), {"k": lock}).scalar()
        conn.commit()
        if not got:
            return False
        try:
            fn()
        finally:
            conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": lock})
            conn.commit()
        return True

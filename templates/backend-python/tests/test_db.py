import pytest
from sqlalchemy import Engine
from sqlalchemy.pool import QueuePool

from app.db import DBError, exclusive, open_engine, ping, redact, sqlalchemy_url

# Parses fine; the pool connects lazily, so no server is needed.
UNREACHABLE = "postgres://app:hunter2@127.0.0.1:1/app?connect_timeout=1"


def test_open_sets_the_pool_size_explicitly_and_connects_lazily() -> None:
    engine = open_engine(UNREACHABLE, 7)
    try:
        assert isinstance(engine.pool, QueuePool)
        assert engine.pool.size() == 7
        assert engine.pool._max_overflow == 0  # no burst of extra connections
    finally:
        engine.dispose()


def test_one_uri_for_every_stack() -> None:
    assert (
        sqlalchemy_url("postgres://u:p@h:5432/d?sslmode=disable") == "postgresql+psycopg://u:p@h:5432/d?sslmode=disable"
    )
    assert sqlalchemy_url("postgresql://h/d") == "postgresql+psycopg://h/d"
    with pytest.raises(DBError):
        sqlalchemy_url("mysql://h/d")


def test_bad_url_does_not_leak_the_password() -> None:
    with pytest.raises(DBError) as e:
        open_engine("postgres://app:hunter2@127.0.0.1:notaport/app", 2)
    assert "hunter2" not in str(e.value)


def test_redact() -> None:
    assert "hunter2" not in redact("failed for postgres://app:hunter2@h/x", "postgres://app:hunter2@h/x")
    assert redact("host=h password=hunter2 user=u", "") == "host=h password=xxxxx user=u"


def test_ping_fails_without_a_database() -> None:
    engine = open_engine(UNREACHABLE, 2)
    try:
        with pytest.raises(Exception, match=r"connect|refused|failed"):
            ping(engine)()
    finally:
        engine.dispose()


def test_ping_against_a_real_database(pg_engine: Engine) -> None:
    ping(pg_engine)()


def test_exclusive(pg_engine: Engine) -> None:
    inner: list[bool] = []
    ran = exclusive(pg_engine, 42, lambda: inner.append(exclusive(pg_engine, 42, lambda: None)))
    assert ran
    assert inner == [False], "a second holder ran while the lock was taken"
    assert exclusive(pg_engine, 42, lambda: None), "the lock was not released"

import dataclasses

import pytest

from app.db import open_engine
from app.deps import build_deps, new_auth
from app.settings import Config, ConfigError

UNREACHABLE = "postgres://app:app@127.0.0.1:1/app?connect_timeout=1"


def test_without_a_database_there_is_no_sign_in() -> None:
    d = build_deps(Config(env="dev", no_database=True), None)
    assert d.auth is None
    assert d.checks == []
    assert d.pages is not None
    assert d.ip_limit is not None


def test_with_a_database_nothing_is_missing() -> None:
    engine = open_engine(UNREACHABLE, 2)
    try:
        d = build_deps(Config(env="dev", database_url=UNREACHABLE, session_secret="s" * 32), engine)
        for f in dataclasses.fields(d):
            assert getattr(d, f.name) is not None, f"{f.name} is not wired"
        assert [c.name for c in d.checks] == ["db"]
        assert d.auth is not None
        assert not d.auth.secure, "dev over http"
    finally:
        engine.dispose()


def test_missing_secret_is_refused_in_prod_and_random_elsewhere() -> None:
    engine = open_engine(UNREACHABLE, 2)
    try:
        with pytest.raises(ConfigError, match="SESSION_SECRET"):
            new_auth(Config(env="prod", database_url=UNREACHABLE), engine)
        a = new_auth(Config(env="test", database_url=UNREACHABLE), engine)
        b = new_auth(Config(env="test", database_url=UNREACHABLE), engine)
        assert len(a.secret) == 32
        assert a.secret != b.secret
    finally:
        engine.dispose()

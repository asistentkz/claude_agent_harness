"""PGStore against a real database: the same suite as MemStore, plus cleanup."""

import datetime as dt

import pytest
from sqlalchemy import Engine, text

from app.auth.model import IDLE_TIMEOUT, Role, Session, Token, TokenKind, User
from app.auth.store import PGStore
from tests.auth.store_suite import NOW, StoreSuite, unique


class TestPGStore(StoreSuite):
    @pytest.fixture
    def store(self, pg_engine: Engine) -> PGStore:
        return PGStore(pg_engine)


def test_cleanup_deletes_only_dead_rows(pg_engine: Engine) -> None:
    store = PGStore(pg_engine)
    u = store.create_user(User(login=unique("clean"), role=Role.USER, created_at=NOW))

    def sess(last_seen: dt.datetime) -> Session:
        return Session(
            token_hash=unique("h"),
            user_id=u.id,
            csrf_token="c",
            created_at=NOW,
            last_seen_at=last_seen,
            expires_at=NOW + dt.timedelta(days=1),
        )

    live, idle = sess(NOW), sess(NOW - IDLE_TIMEOUT - dt.timedelta(minutes=1))
    store.create_session(live)
    store.create_session(idle)
    old = store.create_token(
        Token(kind=TokenKind.RESET, token_hash=unique("t"), user_id=u.id, expires_at=NOW - dt.timedelta(days=31))
    )
    store.cleanup(NOW)
    with pg_engine.connect() as c:
        hashes = set(c.execute(text("SELECT token_hash FROM sessions WHERE user_id = :u"), {"u": u.id}).scalars())
        tokens = c.execute(text("SELECT count(*) FROM auth_tokens WHERE id = :id"), {"id": old.id}).scalar_one()
    assert hashes == {live.token_hash}
    assert tokens == 0

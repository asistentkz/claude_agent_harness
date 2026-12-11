"""The behaviour every Store must show. It runs against MemStore in unit tests
and against PGStore when TEST_DATABASE_URL is set."""

import datetime as dt
import itertools
import threading
import time

import pytest

from app.auth.model import (
    BLOCK_FOR,
    MAX_FAILURES,
    SESSION_MAX_AGE,
    ExistsError,
    NotFoundError,
    Role,
    Session,
    Token,
    TokenKind,
    TokenUsedError,
    User,
)
from app.auth.store import Store

NOW = dt.datetime(2030, 1, 2, 3, 4, 5, tzinfo=dt.UTC)
_seq = itertools.count()


def unique(prefix: str) -> str:
    """Keeps rows of parallel or repeated runs apart in a shared database."""
    return f"{prefix}-{time.time_ns()}-{next(_seq)}@example.com"


class StoreSuite:
    """Subclass as Test<Name> and provide the store fixture."""

    def test_users(self, store: Store) -> None:
        login = unique("user")
        u = store.create_user(User(login=login, role=Role.USER, created_at=NOW))
        assert u.id != 0
        with pytest.raises(ExistsError):
            store.create_user(User(login=login, role=Role.USER, created_at=NOW))
        got = store.user_by_login(login)
        assert got.id == u.id
        assert got.password_hash == ""
        with pytest.raises(NotFoundError):
            store.user_by_login(unique("nobody"))
        store.set_password(u.id, "hash-1")
        assert store.user_by_id(u.id).password_hash == "hash-1"
        store.disable_user(u.id, NOW)
        assert store.user_by_id(u.id).disabled_at is not None
        with pytest.raises(NotFoundError):
            store.set_password(10**12, "x")

    def test_admin(self, store: Store) -> None:
        store.create_user(User(login=unique("admin"), role=Role.ADMIN, created_at=NOW))
        assert store.has_admin()

    def test_sessions(self, store: Store) -> None:
        u = store.create_user(User(login=unique("sess"), role=Role.USER, created_at=NOW))

        def sess(csrf: str) -> Session:
            return Session(
                token_hash=unique("hash"),
                user_id=u.id,
                csrf_token=csrf,
                created_at=NOW,
                last_seen_at=NOW,
                expires_at=NOW + SESSION_MAX_AGE,
                ip="192.0.2.1",
                user_agent="test",
            )

        a, b = sess("csrf-a"), sess("csrf-b")
        store.create_session(a)
        store.create_session(b)
        got = store.session_by_hash(a.token_hash)
        assert (got.user_id, got.csrf_token, got.expires_at) == (u.id, "csrf-a", a.expires_at)
        later = NOW + dt.timedelta(hours=1)
        store.touch_session(a.token_hash, later)
        assert store.session_by_hash(a.token_hash).last_seen_at == later
        store.delete_session(a.token_hash)
        with pytest.raises(NotFoundError):
            store.session_by_hash(a.token_hash)
        store.delete_user_sessions(u.id)
        with pytest.raises(NotFoundError):
            store.session_by_hash(b.token_hash)

    def test_attempts(self, store: Store) -> None:
        login = unique("att")
        a = store.attempt(login, "192.0.2.1")
        assert (a.failed_count, a.blocked_until) == (0, None)
        for i in range(1, MAX_FAILURES + 1):
            got = store.record_failure(login, "192.0.2.1", NOW)
            if i < MAX_FAILURES:
                assert (got.failed_count, got.window_started_at) == (i, NOW)
            else:
                assert (got.blocks, got.blocked_until, got.failed_count) == (1, NOW + BLOCK_FOR, 0)
        got = store.attempt(login, "192.0.2.1")
        assert (got.blocks, got.blocked_until) == (1, NOW + BLOCK_FOR)
        other = store.attempt(login, "192.0.2.2")
        assert (other.failed_count, other.blocks) == (0, 0), "attempts leak across IPs"
        store.clear_attempt(login, "192.0.2.1")
        cleared = store.attempt(login, "192.0.2.1")
        assert (cleared.failed_count, cleared.blocks) == (0, 0)

    def test_concurrent_failures_all_count(self, store: Store) -> None:
        login = unique("race")
        n = MAX_FAILURES - 1
        errors: list[BaseException] = []

        def fail() -> None:
            try:
                store.record_failure(login, "192.0.2.9", NOW)
            except BaseException as exc:
                errors.append(exc)

        threads = [threading.Thread(target=fail) for _ in range(n)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert errors == []
        assert store.attempt(login, "192.0.2.9").failed_count == n

    def test_tokens(self, store: Store) -> None:
        u = store.create_user(User(login=unique("tok"), role=Role.USER, created_at=NOW))

        def token(kind: TokenKind) -> Token:
            return Token(kind=kind, token_hash=unique("th"), user_id=u.id, expires_at=NOW + dt.timedelta(hours=1))

        tok = store.create_token(token(TokenKind.RESET))
        assert tok.id != 0
        got = store.token_by_hash(tok.token_hash)
        assert (got.id, got.used_at, got.created_by) == (tok.id, None, 0)
        store.consume_token(tok.id, NOW, "hash-new")
        assert store.user_by_id(u.id).password_hash == "hash-new"
        with pytest.raises(TokenUsedError):
            store.consume_token(tok.id, NOW, "hash-again")
        assert store.user_by_id(u.id).password_hash == "hash-new", "a used token changed the password"
        with pytest.raises(NotFoundError):
            store.consume_token(10**12, NOW, "x")

        old = store.create_token(token(TokenKind.RESET))
        invite = store.create_token(token(TokenKind.INVITE))
        store.revoke_tokens(u.id, TokenKind.RESET, NOW)
        assert store.token_by_hash(old.token_hash).used_at is not None
        assert store.token_by_hash(invite.token_hash).used_at is None, "revoke touched another kind"

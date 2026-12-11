import datetime as dt

from app.auth.model import (
    BLOCK_FOR,
    FAILURE_WINDOW,
    MAX_FAILURES,
    Attempt,
    BlockedError,
    InvalidCredentialsError,
    Session,
    User,
    next_failure,
)

NOW = dt.datetime(2030, 1, 1, tzinfo=dt.UTC)


def test_limits_match_the_guide() -> None:
    assert MAX_FAILURES == 5
    assert FAILURE_WINDOW == BLOCK_FOR == dt.timedelta(minutes=15)


def test_a_block_is_an_invalid_credentials_error() -> None:
    e = BlockedError(dt.timedelta(minutes=3))
    assert isinstance(e, InvalidCredentialsError)
    assert str(e) == str(InvalidCredentialsError())


def test_secrets_stay_out_of_repr() -> None:
    u = User(login="alice", password_hash="secret-hash")
    s = Session(token_hash="h", user_id=1, csrf_token="csrf-secret", created_at=NOW, last_seen_at=NOW, expires_at=NOW)
    assert "secret-hash" not in repr(u)
    assert "csrf-secret" not in repr(s)


def test_next_failure_counts_and_blocks() -> None:
    a = Attempt(login="x", ip="y")
    for i in range(1, MAX_FAILURES):
        a = next_failure(a, NOW)
        assert (a.failed_count, a.window_started_at, a.blocked_until) == (i, NOW, None)
    a = next_failure(a, NOW)
    assert (a.failed_count, a.window_started_at, a.blocks, a.blocked_until) == (0, None, 1, NOW + BLOCK_FOR)

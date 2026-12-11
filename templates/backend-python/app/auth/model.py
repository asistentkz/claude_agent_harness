"""Types, limits and errors of sign-in."""

import datetime as dt
from dataclasses import dataclass, field
from enum import StrEnum


class Role(StrEnum):
    ADMIN = "admin"
    USER = "user"


class TokenKind(StrEnum):
    INVITE = "invite"
    RESET = "reset"


MAX_FAILURES = 5
FAILURE_WINDOW = dt.timedelta(minutes=15)
BLOCK_FOR = dt.timedelta(minutes=15)
MAX_BLOCK = dt.timedelta(hours=24)

SESSION_MAX_AGE = dt.timedelta(days=14)
IDLE_TIMEOUT = dt.timedelta(hours=24)
# Spares the database a write on every request.
TOUCH_EVERY = dt.timedelta(minutes=1)

INVITE_TTL = dt.timedelta(days=7)
RESET_TTL = dt.timedelta(hours=1)
PRE_SESSION_TTL = dt.timedelta(hours=1)

MIN_PASSWORD = 12
MAX_PASSWORD = 128
MAX_LOGIN = 254

CSRF_FIELD = "_csrf"
CSRF_HEADER = "X-CSRF-Token"

MIN_SECRET = 32

EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)


class AuthError(Exception):
    pass


class NotFoundError(AuthError):
    pass


class ExistsError(AuthError):
    """A duplicate login or hash."""


class TokenUsedError(AuthError):
    pass


class AdminExistsError(AuthError):
    def __init__(self) -> None:
        super().__init__("an admin already exists")


class InvalidLoginError(AuthError):
    def __init__(self) -> None:
        super().__init__(f"login must be 1 to {MAX_LOGIN} characters")


class WeakPasswordError(AuthError):
    """The reason is safe to show."""


class InvalidCredentialsError(AuthError):
    """The only answer to a failed sign-in, whatever the cause: unknown login,
    wrong password, no password yet, disabled."""

    def __init__(self) -> None:
        super().__init__("invalid login or password")


class BlockedError(InvalidCredentialsError):
    """A sign-in refused because the login and IP pair is blocked. It is an
    InvalidCredentialsError, so the answer does not differ; only Retry-After is added."""

    def __init__(self, retry_after: dt.timedelta) -> None:
        super().__init__()
        self.retry_after = retry_after


class NoSessionError(AuthError):
    pass


class InvalidTokenError(AuthError):
    """Unknown, used and expired links alike."""

    def __init__(self) -> None:
        super().__init__("invalid or expired link")


class BusyError(AuthError):
    """Every password hashing slot stayed taken too long: the handler answers
    503 with Retry-After instead of queueing forever."""

    def __init__(self) -> None:
        super().__init__("password hashing is busy")


class MalformedHashError(AuthError):
    def __init__(self) -> None:
        super().__init__("malformed password hash")


@dataclass(kw_only=True)
class User:
    id: int = 0
    login: str
    password_hash: str = field(default="", repr=False)
    role: Role = Role.USER
    disabled_at: dt.datetime | None = None
    created_at: dt.datetime = EPOCH


@dataclass(kw_only=True)
class Session:
    token_hash: str
    user_id: int
    csrf_token: str = field(repr=False)
    created_at: dt.datetime
    last_seen_at: dt.datetime
    expires_at: dt.datetime
    ip: str = ""
    user_agent: str = ""


@dataclass(kw_only=True)
class Attempt:
    login: str
    ip: str
    failed_count: int = 0
    window_started_at: dt.datetime | None = None
    blocked_until: dt.datetime | None = None
    # Blocks in a row: each next block lasts twice as long.
    blocks: int = 0


@dataclass(kw_only=True)
class Token:
    id: int = 0
    kind: TokenKind
    token_hash: str
    user_id: int
    expires_at: dt.datetime
    used_at: dt.datetime | None = None
    # The admin who issued it; 0 for the CLI.
    created_by: int = 0


@dataclass(frozen=True)
class Current:
    """The signed-in user and session; user carries no password hash."""

    user: User
    session: Session


def next_failure(a: Attempt, now: dt.datetime) -> Attempt:
    """The pair after one more failure: MAX_FAILURES within FAILURE_WINDOW block
    it. Each block in a row lasts twice as long, up to MAX_BLOCK; the streak ends
    only with a successful sign-in. Stores apply it inside record_failure, atomically."""
    failed, window = a.failed_count, a.window_started_at
    if window is None or now - window > FAILURE_WINDOW:
        failed, window = 0, now
    failed += 1
    blocks, blocked_until = a.blocks, a.blocked_until
    if failed >= MAX_FAILURES:
        blocks += 1
        block = BLOCK_FOR
        for _ in range(1, blocks):
            if block >= MAX_BLOCK:
                break
            block *= 2
        blocked_until = now + min(block, MAX_BLOCK)
        failed, window = 0, None
    return Attempt(
        login=a.login,
        ip=a.ip,
        failed_count=failed,
        window_started_at=window,
        blocked_until=blocked_until,
        blocks=blocks,
    )

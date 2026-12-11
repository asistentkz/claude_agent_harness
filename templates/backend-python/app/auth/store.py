"""Where accounts, sessions, attempts and tokens live: the Store contract and
PGStore on the service's PostgreSQL (migrations/versions/*_auth.py)."""

import datetime as dt
from typing import Any, Protocol

from sqlalchemy import Connection, Engine, Row, text
from sqlalchemy.exc import IntegrityError

from app.auth.model import (
    IDLE_TIMEOUT,
    MAX_BLOCK,
    Attempt,
    ExistsError,
    NotFoundError,
    Role,
    Session,
    Token,
    TokenKind,
    TokenUsedError,
    User,
    next_failure,
)


class Store(Protocol):
    """Lookups that find nothing raise NotFoundError; a duplicate login or hash raises ExistsError."""

    def create_user(self, u: User) -> User: ...
    def user_by_login(self, login: str) -> User: ...
    def user_by_id(self, user_id: int) -> User: ...
    def has_admin(self) -> bool: ...
    def set_password(self, user_id: int, password_hash: str) -> None: ...
    def disable_user(self, user_id: int, at: dt.datetime) -> None: ...

    def create_session(self, s: Session) -> None: ...
    def session_by_hash(self, token_hash: str) -> Session: ...
    def touch_session(self, token_hash: str, at: dt.datetime) -> None: ...
    def delete_session(self, token_hash: str) -> None: ...
    def delete_user_sessions(self, user_id: int) -> None: ...

    def attempt(self, login: str, ip: str) -> Attempt:
        """A fresh Attempt for a pair never seen."""
        ...

    def record_failure(self, login: str, ip: str, now: dt.datetime) -> Attempt:
        """Apply next_failure to the stored pair as one atomic step: parallel
        failures each count, none is lost to a read-modify-write race."""
        ...

    def clear_attempt(self, login: str, ip: str) -> None: ...

    def create_token(self, t: Token) -> Token: ...
    def token_by_hash(self, token_hash: str) -> Token: ...

    def revoke_tokens(self, user_id: int, kind: TokenKind, at: dt.datetime) -> None:
        """Mark unused tokens of one kind as used."""
        ...

    def consume_token(self, token_id: int, at: dt.datetime, password_hash: str) -> None:
        """Mark the token used and set the password in one transaction; a used
        token raises TokenUsedError and changes nothing."""
        ...


def _unique_violation(exc: IntegrityError) -> bool:
    return getattr(exc.orig, "sqlstate", None) == "23505"


_USER_COLUMNS = "id, login, password_hash, role, disabled_at, created_at"
_SESSION_COLUMNS = "token_hash, user_id, csrf_token, created_at, last_seen_at, expires_at, ip, user_agent"


def _user(row: Row[Any] | None) -> User:
    if row is None:
        raise NotFoundError
    return User(
        id=row.id,
        login=row.login,
        password_hash=row.password_hash,
        role=Role(row.role),
        disabled_at=row.disabled_at,
        created_at=row.created_at,
    )


def _attempt(login: str, ip: str, row: Row[Any] | None) -> Attempt:
    if row is None:
        return Attempt(login=login, ip=ip)
    return Attempt(
        login=login,
        ip=ip,
        failed_count=row.failed_count,
        window_started_at=row.window_started_at,
        blocked_until=row.blocked_until,
        blocks=row.blocks,
    )


class PGStore:
    """Every statement is parameterized: nothing from input is glued into SQL."""

    def __init__(self, engine: Engine) -> None:
        self.engine = engine

    def _exec(self, sql: str, **params: object) -> None:
        """An UPDATE that must hit a row."""
        with self.engine.begin() as c:
            if c.execute(text(sql), params).rowcount == 0:
                raise NotFoundError

    def create_user(self, u: User) -> User:
        try:
            with self.engine.begin() as c:
                new_id = c.execute(
                    text(
                        "INSERT INTO users (login, password_hash, role, created_at)"
                        " VALUES (:login, :hash, :role, :at) RETURNING id"
                    ),
                    {"login": u.login, "hash": u.password_hash, "role": str(u.role), "at": u.created_at},
                ).scalar_one()
        except IntegrityError as exc:
            if _unique_violation(exc):
                raise ExistsError from None
            raise
        return User(
            id=new_id,
            login=u.login,
            password_hash=u.password_hash,
            role=u.role,
            disabled_at=u.disabled_at,
            created_at=u.created_at,
        )

    def user_by_login(self, login: str) -> User:
        with self.engine.connect() as c:
            return _user(c.execute(text(f"SELECT {_USER_COLUMNS} FROM users WHERE login = :v"), {"v": login}).first())  # noqa: S608 - constant columns

    def user_by_id(self, user_id: int) -> User:
        with self.engine.connect() as c:
            return _user(c.execute(text(f"SELECT {_USER_COLUMNS} FROM users WHERE id = :v"), {"v": user_id}).first())  # noqa: S608 - constant columns

    def has_admin(self) -> bool:
        with self.engine.connect() as c:
            sql = text("SELECT EXISTS (SELECT 1 FROM users WHERE role = :r)")
            return bool(c.execute(sql, {"r": str(Role.ADMIN)}).scalar_one())

    def set_password(self, user_id: int, password_hash: str) -> None:
        self._exec("UPDATE users SET password_hash = :h WHERE id = :id", id=user_id, h=password_hash)

    def disable_user(self, user_id: int, at: dt.datetime) -> None:
        self._exec("UPDATE users SET disabled_at = :at WHERE id = :id", id=user_id, at=at)

    def create_session(self, s: Session) -> None:
        try:
            with self.engine.begin() as c:
                c.execute(
                    text(
                        f"INSERT INTO sessions ({_SESSION_COLUMNS}) VALUES"  # noqa: S608 - constant columns
                        " (:token_hash, :user_id, :csrf_token, :created_at, :last_seen_at,"
                        " :expires_at, :ip, :user_agent)"
                    ),
                    {
                        "token_hash": s.token_hash,
                        "user_id": s.user_id,
                        "csrf_token": s.csrf_token,
                        "created_at": s.created_at,
                        "last_seen_at": s.last_seen_at,
                        "expires_at": s.expires_at,
                        "ip": s.ip,
                        "user_agent": s.user_agent,
                    },
                )
        except IntegrityError as exc:
            if _unique_violation(exc):
                raise ExistsError from None
            raise

    def session_by_hash(self, token_hash: str) -> Session:
        with self.engine.connect() as c:
            sql = text(f"SELECT {_SESSION_COLUMNS} FROM sessions WHERE token_hash = :h")  # noqa: S608 - constant columns
            row = c.execute(sql, {"h": token_hash}).first()
        if row is None:
            raise NotFoundError
        return Session(
            token_hash=row.token_hash,
            user_id=row.user_id,
            csrf_token=row.csrf_token,
            created_at=row.created_at,
            last_seen_at=row.last_seen_at,
            expires_at=row.expires_at,
            ip=row.ip,
            user_agent=row.user_agent,
        )

    def touch_session(self, token_hash: str, at: dt.datetime) -> None:
        self._exec("UPDATE sessions SET last_seen_at = :at WHERE token_hash = :h", h=token_hash, at=at)

    def delete_session(self, token_hash: str) -> None:
        with self.engine.begin() as c:
            c.execute(text("DELETE FROM sessions WHERE token_hash = :h"), {"h": token_hash})

    def delete_user_sessions(self, user_id: int) -> None:
        with self.engine.begin() as c:
            c.execute(text("DELETE FROM sessions WHERE user_id = :id"), {"id": user_id})

    def attempt(self, login: str, ip: str) -> Attempt:
        with self.engine.connect() as c:
            row = c.execute(
                text(
                    "SELECT failed_count, window_started_at, blocked_until, blocks"
                    " FROM login_attempts WHERE login = :login AND ip = :ip"
                ),
                {"login": login, "ip": ip},
            ).first()
        return _attempt(login, ip, row)

    def record_failure(self, login: str, ip: str, now: dt.datetime) -> Attempt:
        """Locks the pair's row for the transaction, so concurrent failures queue up and each one counts."""
        with self.engine.begin() as c:
            return _record_failure(c, login, ip, now)

    def clear_attempt(self, login: str, ip: str) -> None:
        with self.engine.begin() as c:
            c.execute(text("DELETE FROM login_attempts WHERE login = :login AND ip = :ip"), {"login": login, "ip": ip})

    def create_token(self, t: Token) -> Token:
        try:
            with self.engine.begin() as c:
                new_id = c.execute(
                    text(
                        "INSERT INTO auth_tokens (kind, token_hash, user_id, expires_at, created_by)"
                        " VALUES (:kind, :hash, :user_id, :expires_at, :created_by) RETURNING id"
                    ),
                    {
                        "kind": str(t.kind),
                        "hash": t.token_hash,
                        "user_id": t.user_id,
                        "expires_at": t.expires_at,
                        "created_by": t.created_by or None,
                    },
                ).scalar_one()
        except IntegrityError as exc:
            if _unique_violation(exc):
                raise ExistsError from None
            raise
        return Token(
            id=new_id,
            kind=t.kind,
            token_hash=t.token_hash,
            user_id=t.user_id,
            expires_at=t.expires_at,
            used_at=t.used_at,
            created_by=t.created_by,
        )

    def token_by_hash(self, token_hash: str) -> Token:
        with self.engine.connect() as c:
            row = c.execute(
                text(
                    "SELECT id, kind, token_hash, user_id, expires_at, used_at, COALESCE(created_by, 0) AS created_by"
                    " FROM auth_tokens WHERE token_hash = :h"
                ),
                {"h": token_hash},
            ).first()
        if row is None:
            raise NotFoundError
        return Token(
            id=row.id,
            kind=TokenKind(row.kind),
            token_hash=row.token_hash,
            user_id=row.user_id,
            expires_at=row.expires_at,
            used_at=row.used_at,
            created_by=row.created_by,
        )

    def revoke_tokens(self, user_id: int, kind: TokenKind, at: dt.datetime) -> None:
        with self.engine.begin() as c:
            c.execute(
                text(
                    "UPDATE auth_tokens SET used_at = :at WHERE user_id = :user_id AND kind = :kind AND used_at IS NULL"
                ),
                {"user_id": user_id, "kind": str(kind), "at": at},
            )

    def consume_token(self, token_id: int, at: dt.datetime, password_hash: str) -> None:
        with self.engine.begin() as c:
            user_id = c.execute(
                text("UPDATE auth_tokens SET used_at = :at WHERE id = :id AND used_at IS NULL RETURNING user_id"),
                {"id": token_id, "at": at},
            ).scalar()
            if user_id is None:
                exists = c.execute(text("SELECT EXISTS (SELECT 1 FROM auth_tokens WHERE id = :id)"), {"id": token_id})
                raise TokenUsedError if exists.scalar_one() else NotFoundError
            res = c.execute(
                text("UPDATE users SET password_hash = :h WHERE id = :id"), {"id": user_id, "h": password_hash}
            )
            if res.rowcount == 0:
                raise NotFoundError

    def cleanup(self, now: dt.datetime) -> None:
        """Delete what can no longer be used, so the tables do not grow forever:
        dead sessions, attempt rows idle past the longest block, tokens expired a
        month ago. A background job runs it under db.exclusive."""
        with self.engine.begin() as c:
            c.execute(
                text("DELETE FROM sessions WHERE expires_at <= :now OR last_seen_at < :idle"),
                {"now": now, "idle": now - IDLE_TIMEOUT},
            )
            c.execute(
                text(
                    "DELETE FROM login_attempts"
                    " WHERE (blocked_until IS NULL AND window_started_at IS NULL)"
                    " OR GREATEST(blocked_until, window_started_at) < :cutoff"
                ),
                {"cutoff": now - MAX_BLOCK},
            )
            c.execute(
                text("DELETE FROM auth_tokens WHERE expires_at < :cutoff"), {"cutoff": now - dt.timedelta(days=30)}
            )


def _record_failure(c: Connection, login: str, ip: str, now: dt.datetime) -> Attempt:
    params = {"login": login, "ip": ip}
    c.execute(
        text("INSERT INTO login_attempts (login, ip) VALUES (:login, :ip) ON CONFLICT (login, ip) DO NOTHING"), params
    )
    row = c.execute(
        text(
            "SELECT failed_count, window_started_at, blocked_until, blocks"
            " FROM login_attempts WHERE login = :login AND ip = :ip FOR UPDATE"
        ),
        params,
    ).first()
    out = next_failure(_attempt(login, ip, row), now)
    c.execute(
        text(
            "UPDATE login_attempts SET failed_count = :n, window_started_at = :w, blocked_until = :b, blocks = :k"
            " WHERE login = :login AND ip = :ip"
        ),
        {**params, "n": out.failed_count, "w": out.window_started_at, "b": out.blocked_until, "k": out.blocks},
    )
    return out

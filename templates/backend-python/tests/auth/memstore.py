"""An in-memory Store for unit tests. It passes the same StoreSuite as PGStore,
so the double cannot drift from the real thing."""

import dataclasses
import datetime as dt
import threading

from app.auth.model import (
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


class MemStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._next_id = 0
        self.users: dict[int, User] = {}
        self.sessions: dict[str, Session] = {}
        self.attempts: dict[tuple[str, str], Attempt] = {}
        self.tokens: dict[int, Token] = {}

    def _id(self) -> int:
        self._next_id += 1
        return self._next_id

    def create_user(self, u: User) -> User:
        with self._lock:
            if any(x.login == u.login for x in self.users.values()):
                raise ExistsError
            u = dataclasses.replace(u, id=self._id())
            self.users[u.id] = u
            return dataclasses.replace(u)

    def user_by_login(self, login: str) -> User:
        with self._lock:
            for u in self.users.values():
                if u.login == login:
                    return dataclasses.replace(u)
        raise NotFoundError

    def user_by_id(self, user_id: int) -> User:
        with self._lock:
            if user_id not in self.users:
                raise NotFoundError
            return dataclasses.replace(self.users[user_id])

    def has_admin(self) -> bool:
        with self._lock:
            return any(u.role == Role.ADMIN for u in self.users.values())

    def set_password(self, user_id: int, password_hash: str) -> None:
        with self._lock:
            if user_id not in self.users:
                raise NotFoundError
            self.users[user_id].password_hash = password_hash

    def disable_user(self, user_id: int, at: dt.datetime) -> None:
        with self._lock:
            if user_id not in self.users:
                raise NotFoundError
            self.users[user_id].disabled_at = at

    def create_session(self, s: Session) -> None:
        with self._lock:
            if s.token_hash in self.sessions:
                raise ExistsError
            self.sessions[s.token_hash] = dataclasses.replace(s)

    def session_by_hash(self, token_hash: str) -> Session:
        with self._lock:
            if token_hash not in self.sessions:
                raise NotFoundError
            return dataclasses.replace(self.sessions[token_hash])

    def touch_session(self, token_hash: str, at: dt.datetime) -> None:
        with self._lock:
            if token_hash not in self.sessions:
                raise NotFoundError
            self.sessions[token_hash].last_seen_at = at

    def delete_session(self, token_hash: str) -> None:
        with self._lock:
            self.sessions.pop(token_hash, None)

    def delete_user_sessions(self, user_id: int) -> None:
        with self._lock:
            for k in [k for k, s in self.sessions.items() if s.user_id == user_id]:
                del self.sessions[k]

    def attempt(self, login: str, ip: str) -> Attempt:
        with self._lock:
            return dataclasses.replace(self.attempts.get((login, ip)) or Attempt(login=login, ip=ip))

    def record_failure(self, login: str, ip: str, now: dt.datetime) -> Attempt:
        with self._lock:
            a = next_failure(self.attempts.get((login, ip)) or Attempt(login=login, ip=ip), now)
            self.attempts[(login, ip)] = a
            return dataclasses.replace(a)

    def clear_attempt(self, login: str, ip: str) -> None:
        with self._lock:
            self.attempts.pop((login, ip), None)

    def create_token(self, t: Token) -> Token:
        with self._lock:
            if any(x.token_hash == t.token_hash for x in self.tokens.values()):
                raise ExistsError
            t = dataclasses.replace(t, id=self._id())
            self.tokens[t.id] = t
            return dataclasses.replace(t)

    def token_by_hash(self, token_hash: str) -> Token:
        with self._lock:
            for t in self.tokens.values():
                if t.token_hash == token_hash:
                    return dataclasses.replace(t)
        raise NotFoundError

    def revoke_tokens(self, user_id: int, kind: TokenKind, at: dt.datetime) -> None:
        with self._lock:
            for t in self.tokens.values():
                if t.user_id == user_id and t.kind == kind and t.used_at is None:
                    t.used_at = at

    def consume_token(self, token_id: int, at: dt.datetime, password_hash: str) -> None:
        with self._lock:
            t = self.tokens.get(token_id)
            if t is None:
                raise NotFoundError
            if t.used_at is not None:
                raise TokenUsedError
            u = self.users.get(t.user_id)
            if u is None:
                raise NotFoundError
            t.used_at = at
            u.password_hash = password_hash

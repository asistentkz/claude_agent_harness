"""Sign-in logic: accounts, sessions, brute-force blocking, invite and reset links."""

import datetime as dt
import hashlib
import ipaddress
import secrets
import threading
from collections.abc import Callable
from typing import NoReturn

from app import logs
from app.auth.hash import Argon2Hasher, Hasher
from app.auth.model import (
    IDLE_TIMEOUT,
    INVITE_TTL,
    MAX_LOGIN,
    MIN_SECRET,
    RESET_TTL,
    SESSION_MAX_AGE,
    TOUCH_EVERY,
    AdminExistsError,
    BlockedError,
    Current,
    InvalidCredentialsError,
    InvalidLoginError,
    InvalidTokenError,
    MalformedHashError,
    NoSessionError,
    NotFoundError,
    Role,
    Session,
    Token,
    TokenKind,
    TokenUsedError,
    User,
)
from app.auth.passwords import check_password, normalize_login
from app.auth.store import Store


def utcnow() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def hash_token(token: str) -> str:
    """The stored form of a session, invite or reset token: SHA-256 hex."""
    return hashlib.sha256(token.encode()).hexdigest()


def new_token() -> str:
    return secrets.token_urlsafe(32)


def _valid_login(login: str) -> None:
    if not 0 < len(login) <= MAX_LOGIN:
        raise InvalidLoginError


class Service:
    def __init__(
        self,
        store: Store,
        *,
        secret: bytes,
        hasher: Hasher | None = None,
        now: Callable[[], dt.datetime] = utcnow,
        secure: bool = True,
    ) -> None:
        """secret signs the pre-session CSRF cookie (at least 32 bytes); secure
        sets the Secure flag and the __Host- cookie prefix."""
        if len(secret) < MIN_SECRET:
            raise ValueError(f"auth: secret is shorter than {MIN_SECRET} bytes")
        self.store = store
        self.secret = secret
        self.hasher: Hasher = hasher or Argon2Hasher()
        self.now = now
        self.secure = secure
        self._dummy_lock = threading.Lock()
        self._dummy = ""

    def check_password(self, login: str, password: str) -> None:
        check_password(login, password)

    def _dummy_hash(self) -> str:
        """Verified when there is no real hash to check, so an unknown login costs
        as much time as a wrong password. Made by the configured hasher, so its
        parameters match real hashes. A failure (BusyError under load) is not
        kept: the next call tries again."""
        with self._dummy_lock:
            if not self._dummy:
                self._dummy = self.hasher.hash(new_token())
            return self._dummy

    def create_user(self, login: str, password: str, role: Role) -> User:
        """An account with a password (CLI, tests, admin tools)."""
        login = normalize_login(login)
        _valid_login(login)
        self.check_password(login, password)
        u = self.store.create_user(
            User(login=login, password_hash=self.hasher.hash(password), role=role, created_at=self.now())
        )
        u.password_hash = ""
        return u

    def user_by_login(self, login: str) -> User:
        """The result carries no password hash."""
        u = self.store.user_by_login(normalize_login(login))
        u.password_hash = ""
        return u

    def login(self, login: str, password: str, ip: str, user_agent: str) -> str:
        """Check the password and open a new session; return the session token for
        the cookie. Every refusal is InvalidCredentialsError (a block is a
        BlockedError, its subclass), and every branch pays for one password
        verification, so neither the answer nor its time tells whether the login exists."""
        login = normalize_login(login)
        now = self.now()
        try:
            _valid_login(login)
        except InvalidLoginError:
            self._verify(self._dummy_hash(), password)
            raise InvalidCredentialsError from None

        key = attempt_key(ip)
        att = self.store.attempt(login, key)
        if att.blocked_until is not None and att.blocked_until > now:
            logs.warn("login_blocked", login=log_id(login), ip=mask_ip(ip))
            raise BlockedError(att.blocked_until - now)

        try:
            u: User | None = self.store.user_by_login(login)
        except NotFoundError:
            u = None
        usable = u is not None and u.password_hash != "" and u.disabled_at is None
        stored = u.password_hash if u is not None and usable else self._dummy_hash()
        ok, readable = self._verify(stored, password)
        if usable and not readable and u is not None:
            logs.error("auth: stored password hash is unreadable", user_id=u.id)
        if u is None or not usable or not ok:
            self.store.record_failure(login, key, now)
            logs.info("login_failed", login=log_id(login), ip=mask_ip(ip))
            raise InvalidCredentialsError

        self.store.clear_attempt(login, key)
        if self.hasher.needs_rehash(stored):
            try:
                self.store.set_password(u.id, self.hasher.hash(password))
            except Exception as exc:  # the sign-in is still valid with the old hash
                logs.warn("auth: rehash not saved", user_id=u.id, err=f"{type(exc).__name__}")
        return self._open_session(u.id, ip, user_agent, now)

    def _verify(self, stored: str, password: str) -> tuple[bool, bool]:
        """(matches, readable). BusyError goes up: it is a refusal, not a failure."""
        try:
            return self.hasher.verify(stored, password), True
        except MalformedHashError:
            return False, False

    def _open_session(self, user_id: int, ip: str, user_agent: str, now: dt.datetime) -> str:
        tok = new_token()
        if len(user_agent) > 256:
            user_agent = user_agent[:256]
        self.store.create_session(
            Session(
                token_hash=hash_token(tok),
                user_id=user_id,
                csrf_token=new_token(),
                created_at=now,
                last_seen_at=now,
                expires_at=now + SESSION_MAX_AGE,
                ip=ip,
                user_agent=user_agent,
            )
        )
        return tok

    def logout(self, token: str) -> None:
        """Close the session of token; an unknown token is not an error."""
        if token:
            self.store.delete_session(hash_token(token))

    def authenticate(self, token: str) -> Current:
        """Expired, idle and unknown sessions are NoSessionError; a disabled user loses every session here."""
        if not token:
            raise NoSessionError
        th = hash_token(token)
        try:
            sess = self.store.session_by_hash(th)
        except NotFoundError:
            raise NoSessionError from None
        now = self.now()
        if now >= sess.expires_at or now - sess.last_seen_at > IDLE_TIMEOUT:
            self._revoke(th)
        try:
            u = self.store.user_by_id(sess.user_id)
        except NotFoundError:
            self._revoke(th)
        if u.disabled_at is not None:
            self.store.delete_user_sessions(u.id)
            logs.info("session_revoked", user_id=u.id, reason="disabled")
            raise NoSessionError
        if now - sess.last_seen_at >= TOUCH_EVERY:
            self.store.touch_session(th, now)
            sess.last_seen_at = now
        u.password_hash = ""
        return Current(user=u, session=sess)

    def _revoke(self, token_hash: str) -> NoReturn:
        self.store.delete_session(token_hash)
        raise NoSessionError

    def create_first_admin(self, login: str) -> str:
        """The first admin without a password; returns the invite token. Only
        while there is no admin: never "the first to sign up"."""
        if self.store.has_admin():
            raise AdminExistsError
        return self._invite(login, Role.ADMIN, 0)

    def invite(self, login: str, created_by: int) -> str:
        """A user without a password; returns the invite token."""
        return self._invite(login, Role.USER, created_by)

    def _invite(self, login: str, role: Role, created_by: int) -> str:
        login = normalize_login(login)
        _valid_login(login)
        u = self.store.create_user(User(login=login, role=role, created_at=self.now()))
        return self._issue(u.id, TokenKind.INVITE, INVITE_TTL, created_by)

    def issue_reset(self, user_id: int, created_by: int) -> str:
        """A reset token for the user; older reset tokens die."""
        self.store.user_by_id(user_id)
        return self._issue(user_id, TokenKind.RESET, RESET_TTL, created_by)

    def _issue(self, user_id: int, kind: TokenKind, ttl: dt.timedelta, created_by: int) -> str:
        now = self.now()
        self.store.revoke_tokens(user_id, kind, now)
        tok = new_token()
        self.store.create_token(
            Token(kind=kind, token_hash=hash_token(tok), user_id=user_id, expires_at=now + ttl, created_by=created_by)
        )
        return tok

    def set_password_with_token(self, token: str, password: str) -> None:
        """Set the password through an invite or reset link. The policy is checked
        before the token is spent, so a rejected password leaves the link usable.
        Every session of the user is closed."""
        try:
            t = self.store.token_by_hash(hash_token(token))
        except NotFoundError:
            raise InvalidTokenError from None
        now = self.now()
        if t.used_at is not None or now >= t.expires_at:
            raise InvalidTokenError
        try:
            u = self.store.user_by_id(t.user_id)
        except NotFoundError:
            raise InvalidTokenError from None
        if u.disabled_at is not None:
            raise InvalidTokenError
        self.check_password(u.login, password)
        new_hash = self.hasher.hash(password)
        try:
            self.store.consume_token(t.id, now, new_hash)
        except TokenUsedError, NotFoundError:
            raise InvalidTokenError from None
        self.store.delete_user_sessions(u.id)
        logs.info("password_changed", user_id=u.id, via=str(t.kind))


def attempt_key(ip: str) -> str:
    """The address part of the brute-force key: IPv4 as is, IPv6 by its /64, which one client owns whole."""
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return ip
    if isinstance(a, ipaddress.IPv6Address):
        if a.ipv4_mapped is not None:
            return str(a.ipv4_mapped)
        return str(ipaddress.IPv6Network((a, 64), strict=False))
    return str(a)


def log_id(login: str) -> str:
    """Stands for a login in the log: enough to group events, not to read the login back."""
    return hash_token(login)[:12]


def mask_ip(ip: str) -> str:
    """The network only: /24 for IPv4, /48 for IPv6."""
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return "invalid"
    if isinstance(a, ipaddress.IPv6Address) and a.ipv4_mapped is None:
        return str(ipaddress.IPv6Network((a, 48), strict=False))
    v4 = a.ipv4_mapped if isinstance(a, ipaddress.IPv6Address) else a
    return str(ipaddress.IPv4Network((v4, 24), strict=False))

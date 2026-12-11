import datetime as dt
import statistics
import threading
import time
from dataclasses import dataclass

import pytest

from app.auth.hash import Argon2Hasher, Argon2Params
from app.auth.model import (
    BLOCK_FOR,
    FAILURE_WINDOW,
    IDLE_TIMEOUT,
    INVITE_TTL,
    MAX_FAILURES,
    RESET_TTL,
    SESSION_MAX_AGE,
    AdminExistsError,
    Attempt,
    BlockedError,
    BusyError,
    InvalidCredentialsError,
    InvalidLoginError,
    InvalidTokenError,
    NoSessionError,
    Role,
    TokenKind,
    User,
    WeakPasswordError,
    next_failure,
)
from app.auth.service import Service, attempt_key, hash_token, log_id, mask_ip
from tests.auth.fakes import Clock, FakeHasher
from tests.auth.memstore import MemStore

GOOD_PW = "correct horse battery"
WRONG_PW = "wrong password!!"
IP1, IP2 = "192.0.2.1", "192.0.2.2"
UA = "test-agent"
SECRET = b"0123456789abcdef0123456789abcdef"


@dataclass
class Env:
    store: MemStore
    clock: Clock
    hasher: FakeHasher
    svc: Service

    def user(self, login: str, role: Role = Role.USER) -> User:
        return self.svc.create_user(login, GOOD_PW, role)

    def login(self, login: str, password: str, ip: str = IP1) -> str:
        return self.svc.login(login, password, ip, UA)


@pytest.fixture
def env() -> Env:
    store, clock, hasher = MemStore(), Clock(), FakeHasher()
    return Env(store, clock, hasher, Service(store, secret=SECRET, hasher=hasher, now=clock.now))


def test_short_secret_is_refused() -> None:
    with pytest.raises(ValueError, match="secret"):
        Service(MemStore(), secret=b"short")


def test_hash_token_is_sha256_hex() -> None:
    assert hash_token("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"


def test_create_user_normalizes_and_hashes(env: Env) -> None:
    u = env.svc.create_user("  Boss@Example.COM ", GOOD_PW, Role.ADMIN)
    assert u.login == "boss@example.com"
    assert u.password_hash == "", "the result carries no hash"
    stored = env.store.user_by_id(u.id)
    assert stored.password_hash.startswith("fake$")
    assert GOOD_PW not in stored.password_hash
    with pytest.raises(InvalidLoginError):
        env.svc.create_user("   ", GOOD_PW, Role.USER)
    with pytest.raises(WeakPasswordError):
        env.svc.create_user("anna", "short", Role.USER)


def test_login_stores_only_the_token_hash(env: Env) -> None:
    env.user("alice")
    tok = env.login("Alice", GOOD_PW)
    sessions = list(env.store.sessions.values())
    assert len(sessions) == 1
    s = sessions[0]
    assert s.token_hash == hash_token(tok)
    assert tok not in s.token_hash
    assert s.expires_at == env.clock.now() + SESSION_MAX_AGE
    assert (s.ip, s.user_agent) == (IP1, UA)
    assert s.csrf_token
    assert s.csrf_token != tok


def test_every_login_creates_a_new_session(env: Env) -> None:
    env.user("alice")
    assert env.login("alice", GOOD_PW) != env.login("alice", GOOD_PW)
    assert len(env.store.sessions) == 2


def test_wrong_password_and_unknown_login_look_the_same(env: Env) -> None:
    env.user("alice")
    before = env.hasher.verifies
    with pytest.raises(InvalidCredentialsError) as wrong:
        env.login("alice", WRONG_PW)
    with pytest.raises(InvalidCredentialsError) as unknown:
        env.login("nobody", WRONG_PW)
    assert type(wrong.value) is type(unknown.value) is InvalidCredentialsError
    assert str(wrong.value) == str(unknown.value)
    assert env.hasher.verifies - before == 2, "both branches pay for one verification"


def test_user_without_password_or_disabled_cannot_log_in(env: Env) -> None:
    env.svc.invite("invited", 0)
    with pytest.raises(InvalidCredentialsError):
        env.login("invited", "")
    u = env.user("alice")
    env.store.disable_user(u.id, env.clock.now())
    with pytest.raises(InvalidCredentialsError):
        env.login("alice", GOOD_PW)


def test_block_after_five_failures_per_login_and_ip(env: Env) -> None:
    env.user("alice")
    for _ in range(MAX_FAILURES):
        with pytest.raises(InvalidCredentialsError):
            env.login("alice", WRONG_PW)
    with pytest.raises(BlockedError) as blocked:
        env.login("alice", GOOD_PW)
    assert blocked.value.retry_after == BLOCK_FOR
    assert isinstance(blocked.value, InvalidCredentialsError), "a block answers like a wrong password"
    assert env.login("alice", GOOD_PW, IP2), "another address is not blocked"
    env.clock.advance(BLOCK_FOR + dt.timedelta(seconds=1))
    assert env.login("alice", GOOD_PW)


def test_unknown_login_is_blocked_too(env: Env) -> None:
    for _ in range(MAX_FAILURES):
        with pytest.raises(InvalidCredentialsError):
            env.login("ghost", WRONG_PW)
    with pytest.raises(BlockedError):
        env.login("ghost", WRONG_PW)


def test_failure_window_restarts(env: Env) -> None:
    env.user("alice")
    for _ in range(MAX_FAILURES - 1):
        with pytest.raises(InvalidCredentialsError):
            env.login("alice", WRONG_PW)
    env.clock.advance(FAILURE_WINDOW + dt.timedelta(seconds=1))
    with pytest.raises(InvalidCredentialsError) as e:
        env.login("alice", WRONG_PW)
    assert not isinstance(e.value, BlockedError)
    assert env.store.attempt("alice", IP1).failed_count == 1


def test_success_resets_the_counter(env: Env) -> None:
    env.user("alice")
    for _ in range(MAX_FAILURES - 1):
        with pytest.raises(InvalidCredentialsError):
            env.login("alice", WRONG_PW)
    env.login("alice", GOOD_PW)
    assert env.store.attempt("alice", IP1).failed_count == 0


def test_repeated_block_doubles() -> None:
    now = dt.datetime(2030, 1, 1, tzinfo=dt.UTC)
    a = Attempt(login="x", ip="y")
    lengths = []
    for _ in range(9):
        for _ in range(MAX_FAILURES):
            a = next_failure(a, now)
        assert a.blocked_until is not None
        lengths.append(a.blocked_until - now)
        now = a.blocked_until
    assert lengths[:3] == [BLOCK_FOR, BLOCK_FOR * 2, BLOCK_FOR * 4]
    assert max(lengths) == dt.timedelta(hours=24)


def test_rehash_on_login(env: Env) -> None:
    u = env.user("alice")
    env.store.set_password(u.id, env.hasher.hash(GOOD_PW))
    env.hasher.rehash = True
    before = env.hasher.hashes
    env.login("alice", GOOD_PW)
    assert env.hasher.hashes == before + 1


def test_authenticate(env: Env) -> None:
    u = env.user("alice")
    tok = env.login("alice", GOOD_PW)
    cur = env.svc.authenticate(tok)
    assert cur.user.id == u.id
    assert cur.user.password_hash == ""
    for bad in ("", "nope"):
        with pytest.raises(NoSessionError):
            env.svc.authenticate(bad)


def test_last_seen_is_touched_at_most_once_per_minute(env: Env) -> None:
    env.user("alice")
    tok = env.login("alice", GOOD_PW)
    start = env.clock.now()
    env.clock.advance(dt.timedelta(seconds=30))
    env.svc.authenticate(tok)
    assert env.store.session_by_hash(hash_token(tok)).last_seen_at == start
    env.clock.advance(dt.timedelta(seconds=31))
    env.svc.authenticate(tok)
    assert env.store.session_by_hash(hash_token(tok)).last_seen_at == env.clock.now()


def test_idle_session_expires(env: Env) -> None:
    env.user("alice")
    tok = env.login("alice", GOOD_PW)
    env.clock.advance(IDLE_TIMEOUT + dt.timedelta(seconds=1))
    with pytest.raises(NoSessionError):
        env.svc.authenticate(tok)
    assert env.store.sessions == {}


def test_session_has_an_absolute_limit(env: Env) -> None:
    env.user("alice")
    tok = env.login("alice", GOOD_PW)
    for _ in range(14):
        env.clock.advance(dt.timedelta(hours=23))
        env.svc.authenticate(tok)
    env.clock.advance(dt.timedelta(days=1))
    with pytest.raises(NoSessionError):
        env.svc.authenticate(tok)


def test_disabled_user_loses_sessions(env: Env) -> None:
    u = env.user("alice")
    tok = env.login("alice", GOOD_PW)
    env.store.disable_user(u.id, env.clock.now())
    with pytest.raises(NoSessionError):
        env.svc.authenticate(tok)
    assert env.store.sessions == {}


def test_logout(env: Env) -> None:
    env.user("alice")
    tok = env.login("alice", GOOD_PW)
    env.svc.logout(tok)
    env.svc.logout("")
    with pytest.raises(NoSessionError):
        env.svc.authenticate(tok)


def test_invite_token(env: Env) -> None:
    tok = env.svc.invite("New@Example.com", 7)
    stored = next(iter(env.store.tokens.values()))
    assert stored.token_hash == hash_token(tok)
    assert (stored.kind, stored.created_by) == (TokenKind.INVITE, 7)
    assert stored.expires_at == env.clock.now() + INVITE_TTL
    env.svc.set_password_with_token(tok, GOOD_PW)
    assert env.login("new@example.com", GOOD_PW)
    with pytest.raises(InvalidTokenError):
        env.svc.set_password_with_token(tok, GOOD_PW + "x")


def test_invite_expires(env: Env) -> None:
    tok = env.svc.invite("late", 0)
    env.clock.advance(INVITE_TTL)
    with pytest.raises(InvalidTokenError):
        env.svc.set_password_with_token(tok, GOOD_PW)


def test_reset_token_closes_sessions_and_kills_older_resets(env: Env) -> None:
    u = env.user("alice")
    session_tok = env.login("alice", GOOD_PW)
    first = env.svc.issue_reset(u.id, 0)
    second = env.svc.issue_reset(u.id, 0)
    with pytest.raises(InvalidTokenError):
        env.svc.set_password_with_token(first, "another long password")
    env.svc.set_password_with_token(second, "another long password")
    with pytest.raises(NoSessionError):
        env.svc.authenticate(session_tok)
    assert env.login("alice", "another long password")


def test_reset_expires_after_an_hour(env: Env) -> None:
    u = env.user("alice")
    tok = env.svc.issue_reset(u.id, 0)
    env.clock.advance(RESET_TTL)
    with pytest.raises(InvalidTokenError):
        env.svc.set_password_with_token(tok, "another long password")


def test_bad_tokens_are_one_error(env: Env) -> None:
    with pytest.raises(InvalidTokenError):
        env.svc.set_password_with_token("nope", GOOD_PW)


def test_weak_password_keeps_the_token(env: Env) -> None:
    tok = env.svc.invite("anna", 0)
    with pytest.raises(WeakPasswordError):
        env.svc.set_password_with_token(tok, "123")
    env.svc.set_password_with_token(tok, GOOD_PW)


def test_first_admin(env: Env) -> None:
    tok = env.svc.create_first_admin("boss")
    assert env.store.user_by_login("boss").role == Role.ADMIN
    env.svc.set_password_with_token(tok, GOOD_PW)
    with pytest.raises(AdminExistsError):
        env.svc.create_first_admin("intruder")


def test_parallel_failures_all_count(env: Env) -> None:
    env.user("alice")
    n = MAX_FAILURES - 1

    def fail() -> None:
        with pytest.raises(InvalidCredentialsError):
            env.login("alice", WRONG_PW)

    threads = [threading.Thread(target=fail) for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert env.store.attempt("alice", IP1).failed_count == n
    with pytest.raises(InvalidCredentialsError):
        env.login("alice", WRONG_PW)
    with pytest.raises(BlockedError):
        env.login("alice", GOOD_PW)


def test_ipv6_attempts_are_keyed_by_network(env: Env) -> None:
    env.user("alice")
    for i in range(MAX_FAILURES):
        with pytest.raises(InvalidCredentialsError):
            env.login("alice", WRONG_PW, f"2001:db8:1:2::{i + 1:x}")
    with pytest.raises(BlockedError):
        env.login("alice", GOOD_PW, "2001:db8:1:2:ffff::1")
    assert env.login("alice", GOOD_PW, "2001:db8:1:3::1")
    assert env.store.attempt("alice", "2001:db8:1:2::/64").blocks == 1


def test_ipv4_mapped_counts_as_ipv4(env: Env) -> None:
    env.user("alice")
    with pytest.raises(InvalidCredentialsError):
        env.login("alice", WRONG_PW, "::ffff:192.0.2.7")
    assert env.store.attempt("alice", "192.0.2.7").failed_count == 1


def test_busy_hasher_is_not_a_failure(env: Env) -> None:
    env.user("alice")
    env.hasher.busy = True
    with pytest.raises(BusyError):
        env.login("alice", WRONG_PW)
    assert env.store.attempt("alice", IP1).failed_count == 0
    env.hasher.busy = False
    assert env.login("alice", GOOD_PW)


class BusyFirstHasher(FakeHasher):
    """Refuses the first hash with BusyError and records what verify got."""

    def __init__(self) -> None:
        super().__init__()
        self.calls = 0
        self.verified: list[str] = []

    def hash(self, password: str) -> str:
        self.calls += 1
        if self.calls == 1:
            raise BusyError
        return super().hash(password)

    def verify(self, encoded: str, password: str) -> bool:
        self.verified.append(encoded)
        return super().verify(encoded, password)


def test_dummy_hash_retries_after_busy() -> None:
    h = BusyFirstHasher()
    svc = Service(MemStore(), secret=SECRET, hasher=h)
    with pytest.raises(BusyError):
        svc.login("ghost", WRONG_PW, IP1, UA)
    h.verified.clear()
    with pytest.raises(InvalidCredentialsError):
        svc.login("ghost2", WRONG_PW, IP1, UA)
    assert len(h.verified) == 1
    assert h.verified[0].startswith("fake$"), "an unknown login must verify a real hash, or its time gives it away"


def test_login_timing_is_aligned() -> None:
    """A fresh IP per attempt keeps the block out of the way. The ratio of
    medians is coarse on purpose: it catches a missing dummy verification, not noise."""
    svc = Service(
        MemStore(),
        secret=SECRET,
        hasher=Argon2Hasher(Argon2Params(memory_kib=8 * 1024, iterations=2, parallelism=1)),
    )
    svc.create_user("alice", GOOD_PW, Role.USER)

    def one(login: str, i: int) -> float:
        start = time.perf_counter()
        with pytest.raises(InvalidCredentialsError):
            svc.login(login, WRONG_PW, f"198.51.100.{i % 250 + 1}", UA)
        return time.perf_counter() - start

    n = 30
    for attempt in range(3):
        wrong = statistics.median(one("alice", attempt * n + i) for i in range(n))
        unknown = statistics.median(one("nobody", attempt * n + i) for i in range(n))
        if max(wrong, unknown) / min(wrong, unknown) < 1.5:
            return
    pytest.fail(f"median wrong password {wrong:.4f}s, unknown login {unknown:.4f}s: ratio >= 1.5")


def test_attempt_key_and_masks() -> None:
    assert attempt_key("192.0.2.7") == "192.0.2.7"
    assert attempt_key("2001:db8:1:2::5") == "2001:db8:1:2::/64"
    assert attempt_key("garbage") == "garbage"
    assert mask_ip("192.0.2.7") == "192.0.2.0/24"
    assert mask_ip("2001:db8:1:2::5") == "2001:db8:1::/48"
    assert mask_ip("nope") == "invalid"
    assert len(log_id("alice")) == 12
    assert "alice" not in log_id("alice")

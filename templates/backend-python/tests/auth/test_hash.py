import os
import threading

import pytest
from argon2 import PasswordHasher, Type, extract_parameters

from app.auth.hash import DEFAULT_ARGON2, HASH_GATE, Argon2Hasher, Argon2Params, Gate
from app.auth.model import BusyError, MalformedHashError

# Small parameters keep the tests fast; the defaults are checked separately.
FAST = Argon2Params(memory_kib=1024, iterations=1, parallelism=1)


def test_default_argon2_matches_the_guide() -> None:
    assert (DEFAULT_ARGON2.memory_kib, DEFAULT_ARGON2.iterations, DEFAULT_ARGON2.parallelism) == (64 * 1024, 3, 2)
    assert (DEFAULT_ARGON2.salt_len, DEFAULT_ARGON2.key_len) == (16, 32)


def test_hash_is_real_argon2id_with_parameters_in_it() -> None:
    encoded = Argon2Hasher().hash("correct horse battery")
    assert encoded.startswith("$argon2id$v=19$m=65536,t=3,p=2$")
    p = extract_parameters(encoded)
    assert (p.type, p.salt_len, p.hash_len) == (Type.ID, 16, 32)


def test_verify() -> None:
    h = Argon2Hasher(FAST)
    encoded = h.hash("correct horse battery")
    assert h.verify(encoded, "correct horse battery")
    assert not h.verify(encoded, "wrong horse battery")


def test_salt_is_random() -> None:
    h = Argon2Hasher(FAST)
    assert h.hash("same password!") != h.hash("same password!")


def test_parameters_are_read_from_the_hash_and_old_ones_need_rehash() -> None:
    old = PasswordHasher(time_cost=1, memory_cost=1024, parallelism=1, type=Type.ID).hash("correct horse battery")
    h = Argon2Hasher(FAST)
    assert h.verify(old, "correct horse battery")
    assert not h.needs_rehash(h.hash("x" * 12))
    assert Argon2Hasher().needs_rehash(old)


@pytest.mark.parametrize(
    "bad",
    [
        "",
        "plain text",
        "$argon2i$v=19$m=1024,t=1,p=1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA",
        "$argon2id$v=19$m=99999999,t=1,p=1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA",
        "$argon2id$v=19$m=1024,t=999,p=1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA",
    ],
)
def test_malformed_or_too_costly_hash_is_refused(bad: str) -> None:
    h = Argon2Hasher(FAST)
    with pytest.raises(MalformedHashError):
        h.verify(bad, "anything at all")
    assert h.needs_rehash(bad)


def test_gate_refuses_after_the_wait() -> None:
    gate = Gate(1, 0.05)
    with gate, pytest.raises(BusyError):
        gate.__enter__()
    with gate:
        pass


def test_hasher_answers_busy_when_the_gate_is_full() -> None:
    gate = Gate(1, 0.05)
    h = Argon2Hasher(FAST, gate)
    held = threading.Event()
    release = threading.Event()

    def hold() -> None:
        with gate:
            held.set()
            release.wait(5)

    t = threading.Thread(target=hold)
    t.start()
    held.wait(5)
    try:
        with pytest.raises(BusyError):
            h.hash("correct horse battery")
    finally:
        release.set()
        t.join()


def test_gate_size_follows_cpus() -> None:
    assert HASH_GATE.slots == max(2, os.cpu_count() or 1)
    assert HASH_GATE.wait == 2.0

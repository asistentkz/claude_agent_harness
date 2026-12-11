"""Password hashes: argon2id, 64 MiB, 3 passes, 2 lanes (guides/auth.md)."""

import os
import threading
from dataclasses import dataclass
from typing import Protocol

from argon2 import PasswordHasher, Type, extract_parameters
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

from app.auth.model import BusyError, MalformedHashError


class Hasher(Protocol):
    def hash(self, password: str) -> str: ...

    def verify(self, encoded: str, password: str) -> bool:
        """False for a wrong password; MalformedHashError for an unreadable hash; BusyError under load."""
        ...

    def needs_rehash(self, encoded: str) -> bool:
        """A hash made with parameters other than the current ones; sign-in replaces it."""
        ...


@dataclass(frozen=True)
class Argon2Params:
    memory_kib: int = 64 * 1024
    iterations: int = 3
    parallelism: int = 2
    salt_len: int = 16
    key_len: int = 32


DEFAULT_ARGON2 = Argon2Params()

# Stored hashes come from our own database, but a corrupted row must not make
# one verification eat all memory.
MAX_ARGON2_MEMORY_KIB = 1024 * 1024
MAX_ARGON2_ITERATIONS = 64


class Gate:
    """Caps argon2 runs in flight: each takes 64 MiB, so a burst of sign-ins
    must not run them all at once and exhaust memory. A caller that waits
    longer than wait seconds gets BusyError."""

    def __init__(self, slots: int, wait: float) -> None:
        self.slots = slots
        self.wait = wait
        self._sem = threading.BoundedSemaphore(slots)

    def __enter__(self) -> None:
        if not self._sem.acquire(timeout=self.wait):
            raise BusyError

    def __exit__(self, *_: object) -> None:
        self._sem.release()


# Shared by every Argon2Hasher: the limit is per process, not per hasher.
HASH_GATE = Gate(max(2, os.cpu_count() or 1), 2.0)


class Argon2Hasher:
    def __init__(self, p: Argon2Params = DEFAULT_ARGON2, gate: Gate = HASH_GATE) -> None:
        self.params = p
        self.gate = gate
        self._ph = PasswordHasher(
            time_cost=p.iterations,
            memory_cost=p.memory_kib,
            parallelism=p.parallelism,
            hash_len=p.key_len,
            salt_len=p.salt_len,
            type=Type.ID,
        )

    def hash(self, password: str) -> str:
        """The PHC string $argon2id$v=19$m=..,t=..,p=..$salt$key: the parameters
        travel with the hash and can be raised later."""
        with self.gate:
            return self._ph.hash(password)

    def verify(self, encoded: str, password: str) -> bool:
        _check_params(encoded)
        with self.gate:
            try:
                return self._ph.verify(encoded, password)
            except VerifyMismatchError:
                return False
            except VerificationError, InvalidHashError:
                raise MalformedHashError from None

    def needs_rehash(self, encoded: str) -> bool:
        try:
            _check_params(encoded)
            return self._ph.check_needs_rehash(encoded)
        except MalformedHashError, InvalidHashError:
            return True


def _check_params(encoded: str) -> None:
    try:
        p = extract_parameters(encoded)
    except InvalidHashError, ValueError:
        raise MalformedHashError from None
    if (
        p.type is not Type.ID
        or not 0 < p.memory_cost <= MAX_ARGON2_MEMORY_KIB
        or not 0 < p.time_cost <= MAX_ARGON2_ITERATIONS
        or p.parallelism < 1
        or not 16 <= p.hash_len <= 1024
        or p.salt_len < 1
    ):
        raise MalformedHashError

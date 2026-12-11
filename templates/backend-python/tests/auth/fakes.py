"""Test doubles for auth: a settable clock and a fast hasher that counts calls."""

import datetime as dt
import hashlib
import threading

from app.auth.model import BusyError

START = dt.datetime(2030, 1, 2, 3, 4, 5, tzinfo=dt.UTC)


class Clock:
    def __init__(self, t: dt.datetime = START) -> None:
        self._t = t
        self._lock = threading.Lock()

    def now(self) -> dt.datetime:
        with self._lock:
            return self._t

    def advance(self, d: dt.timedelta) -> None:
        with self._lock:
            self._t += d


class FakeHasher:
    """Counts calls, so tests can prove both login branches pay for a
    verification. busy makes it raise BusyError; rehash makes needs_rehash true."""

    def __init__(self) -> None:
        self.busy = False
        self.rehash = False
        self.hashes = 0
        self.verifies = 0
        self._lock = threading.Lock()

    @staticmethod
    def _encode(password: str) -> str:
        return "fake$" + hashlib.sha256(password.encode()).hexdigest()

    def hash(self, password: str) -> str:
        if self.busy:
            raise BusyError
        with self._lock:
            self.hashes += 1
        return self._encode(password)

    def verify(self, encoded: str, password: str) -> bool:
        if self.busy:
            raise BusyError
        with self._lock:
            self.verifies += 1
        return encoded == self._encode(password)

    def needs_rehash(self, encoded: str) -> bool:
        return self.rehash

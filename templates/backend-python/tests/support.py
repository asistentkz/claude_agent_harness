"""Shared test wiring: a sign-in service on MemStore and the public app around it."""

from dataclasses import dataclass

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth.service import Service
from app.deps import Deps
from app.httpkit.limiter import Limiter
from app.server import public_app
from app.settings import Config
from app.web.render import Renderer
from tests.auth.fakes import Clock, FakeHasher
from tests.auth.memstore import MemStore

SECRET = b"0123456789abcdef0123456789abcdef"
GOOD_PW = "correct horse battery"


@dataclass
class Site:
    store: MemStore
    clock: Clock
    hasher: FakeHasher
    svc: Service
    app: FastAPI

    def client(self) -> TestClient:
        return TestClient(self.app, follow_redirects=False)


def make_service(secure: bool = False) -> tuple[MemStore, Clock, FakeHasher, Service]:
    store, clock, hasher = MemStore(), Clock(), FakeHasher()
    return store, clock, hasher, Service(store, secret=SECRET, hasher=hasher, now=clock.now, secure=secure)


def make_site(limit: Limiter | None = None, env: str = "dev") -> Site:
    """The public app with sign-in on MemStore; limit None means a limiter roomy enough for any test."""
    store, clock, hasher, svc = make_service()
    cfg = Config(env=env, database_url="postgres://unused/x")
    d = Deps(config=cfg, ip_limit=limit if limit is not None else Limiter(6000, 1000), pages=Renderer(), auth=svc)
    return Site(store, clock, hasher, svc, public_app(d))

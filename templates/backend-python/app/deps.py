"""The whole wiring in one place. Its test fails on any missing dependency: that
is how a missing piece reaches production unnoticed."""

import secrets
from dataclasses import dataclass, field

from sqlalchemy import Engine

from app import db, logs
from app.auth.service import Service
from app.auth.store import PGStore
from app.httpkit.health import Check
from app.httpkit.limiter import Limiter
from app.settings import ENV_PROD, Config, ConfigError
from app.web.render import Renderer


@dataclass
class Deps:
    config: Config
    # Guards the anonymous addresses that do expensive work (password and link
    # checks) per client address. Signed-in calls are limited per user.
    ip_limit: Limiter
    pages: Renderer | None
    checks: list[Check] = field(default_factory=list)
    # None without a database: then there is no sign-in at all.
    auth: Service | None = None


def build_deps(cfg: Config, engine: Engine | None) -> Deps:
    d = Deps(
        config=cfg,
        pages=Renderer(),
        # Room for a whole office signing in from one address, while a password
        # guesser is slowed down on top of the per-login block.
        ip_limit=Limiter(30, 10),
    )
    if engine is None:
        return d
    d.checks.append(Check("db", db.ping(engine)))
    d.auth = new_auth(cfg, engine)
    return d


def new_auth(cfg: Config, engine: Engine) -> Service:
    secret = cfg.session_secret.encode()
    if not secret:
        if cfg.env == ENV_PROD:
            raise ConfigError("SESSION_SECRET is not set: required with APP_ENV=prod and a database")
        # Only pre-session CSRF cookies depend on it: a restart costs an open
        # sign-in form a reload, sessions in the database survive.
        secret = secrets.token_bytes(32)
        logs.warn("SESSION_SECRET is not set: using a random one for this process (dev and test only)")
    return Service(PGStore(engine), secret=secret, secure=cfg.secure_cookies())

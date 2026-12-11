"""The product backend's commands.

    python -m app [serve]                  run the HTTP servers (public and internal)
    python -m app migrate up|status        apply / show migrations
    python -m app migrate down             roll back one migration; only APP_ENV=dev or test
    python -m app admin first --login X    create the first admin; the link goes to secrets/first-admin.txt
    python -m app user create-qa           QA user for the screen tests; only APP_ENV=dev or test
                                           and a database on this machine (--allow-remote-db to override)

Settings come from the environment; .env in backend/ and in the project root fill
what the environment lacks (see envfile.with_env_files). Exit code 2 for settings
and the command line (fix and rerun), 1 for the rest.
"""

import argparse
import asyncio
import ipaddress
import json
import os
import secrets
import sys
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import IO, NoReturn

from alembic import command
from alembic.config import Config as AlembicConfig
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from psycopg.conninfo import conninfo_to_dict
from sqlalchemy import Engine

from app import background, db, logs, server
from app.auth.model import ExistsError, Role
from app.auth.service import Service, utcnow
from app.auth.store import PGStore
from app.deps import build_deps, new_auth
from app.envfile import with_env_files
from app.settings import ENV_DEV, ENV_TEST, Config, ConfigError, Getenv, load

# The project's secrets/ seen from backend/, where the commands run. It is
# git-ignored and closed to the agent.
SECRETS_DIR = Path("../secrets")
BACKEND_DIR = Path(__file__).resolve().parents[1]

LOCK_AUTH_CLEANUP = 1001
# A query running longer is cancelled by the database instead of holding a connection.
STATEMENT_TIMEOUT_MS = 10_000


class UsageError(Exception):
    """A wrong command line; like a settings error it exits with 2."""


class RefusedError(Exception):
    """A command refused for safety (rollback on production, QA user outside dev/test)."""


class _Parser(argparse.ArgumentParser):
    def error(self, message: str) -> NoReturn:
        raise UsageError(f"{self.prog}: {message}")


def _parser() -> _Parser:
    p = _Parser(prog="python -m app", description="Product backend", color=False)
    sub = p.add_subparsers(dest="cmd")
    sub.add_parser("serve", help="run the HTTP servers")
    m = sub.add_parser("migrate", help="apply, roll back or show migrations")
    m.add_argument("action", choices=["up", "down", "status"])
    admin = sub.add_parser("admin", help="admin commands").add_subparsers(dest="admin_cmd", required=True)
    first = admin.add_parser("first", help="create the first admin; the link goes to secrets/first-admin.txt")
    first.add_argument("--login", required=True)
    user = sub.add_parser("user", help="user commands").add_subparsers(dest="user_cmd", required=True)
    qa = user.add_parser("create-qa", help="QA user for the screen tests (dev and test only)")
    qa.add_argument("--allow-remote-db", action="store_true", help="the database really is a disposable test one")
    return p


def main(argv: Sequence[str] | None = None) -> int:
    logs.setup()
    try:
        getenv = with_env_files(lambda k: os.environ.get(k, ""), ".env", "../.env")
        run(list(sys.argv[1:] if argv is None else argv), getenv, sys.stdout)
    except (ConfigError, UsageError) as exc:
        logs.error("exit", err=str(exc))
        return 2
    except Exception as exc:
        logs.error("exit", err=f"{type(exc).__name__}: {exc}" if not isinstance(exc, RefusedError) else str(exc))
        return 1
    return 0


def run(argv: list[str], getenv: Getenv, out: IO[str]) -> None:
    args = _parser().parse_args(argv)
    match args.cmd:
        case None | "serve":
            serve(load(getenv))
        case "migrate":
            # Before the database: a refused down must not even connect.
            migrate_allowed(args.action, getenv("APP_ENV"))
            migrate(load_with_database(getenv, "migrate"), args.action, out)
        case "admin":
            login = args.login.strip()
            if not login:
                raise UsageError("python -m app admin first --login <login>: the login is required")
            cfg = load_with_database(getenv, "admin first")
            with_cli(cfg, out, lambda c: c.admin_first(login))
        case "user":
            qa_allowed(getenv("APP_ENV"))
            cfg = load_with_database(getenv, "user create-qa")
            # Before connecting: APP_ENV=dev with a production DATABASE_URL would
            # otherwise plant a QA user with a password in a file in production.
            qa_database_allowed(cfg.database_url, args.allow_remote_db)
            with_cli(cfg, out, lambda c: c.create_qa())


def load_with_database(getenv: Getenv, what: str) -> Config:
    cfg = load(getenv)
    if cfg.no_database:
        raise ConfigError(f"{what} needs a database: set DATABASE_URL instead of NO_DATABASE=true")
    return cfg


def serve(cfg: Config) -> None:
    engine = (
        None
        if cfg.no_database
        else db.open_engine(cfg.database_url, cfg.db_max_conns, statement_timeout_ms=STATEMENT_TIMEOUT_MS)
    )
    try:
        asyncio.run(_serve(cfg, engine))
    finally:
        if engine is not None:
            engine.dispose()


async def _serve(cfg: Config, engine: Engine | None) -> None:
    d = build_deps(cfg, engine)
    logs.info(
        "starting",
        env=cfg.env,
        listen=cfg.listen_addr,
        internal=cfg.internal_addr,
        db=engine is not None,
        sign_in=d.auth is not None,
    )
    stop = asyncio.Event()
    server.stop_on_signals(stop)
    public = server.listen(cfg.listen_addr)
    try:
        internal = server.listen(cfg.internal_addr)
    except server.ServerError:
        public.close()
        raise

    jobs = background.Group()
    jobs.every("limiter-sweep", 600, lambda: d.ip_limit.sweep(1800))
    if engine is not None:
        store = PGStore(engine)

        def auth_cleanup() -> None:
            db.exclusive(engine, LOCK_AUTH_CLEANUP, lambda: store.cleanup(utcnow()))

        jobs.every("auth-cleanup", 3600, auth_cleanup)
    # Every table that grows needs a cleanup job like auth-cleanup from day one.
    try:
        await server.run(
            [(public, server.public_app(d)), (internal, server.internal_app(d))], server.SHUTDOWN_GRACE, stop
        )
    finally:
        jobs.stop()
        await jobs.wait()


def migrate_allowed(action: str, env: str) -> None:
    """Rolling back drops tables with data. Down needs an explicit dev or test:
    an empty or misspelt APP_ENV is refused."""
    if action == "down" and env.strip().lower() not in (ENV_DEV, ENV_TEST):
        raise RefusedError(
            f"migrate down needs APP_ENV=dev or test, got {env!r}: it drops tables with data;"
            " on production write a new forward migration instead"
        )


def _alembic(engine_conn: object) -> AlembicConfig:
    cfg = AlembicConfig(str(BACKEND_DIR / "alembic.ini"))
    cfg.attributes["connection"] = engine_conn
    return cfg


def migrate(cfg: Config, action: str, out: IO[str]) -> None:
    engine = db.open_engine(cfg.database_url, 2)
    try:
        with engine.begin() as conn:
            alcfg = _alembic(conn)
            script = ScriptDirectory.from_config(alcfg)
            revisions = list(reversed(list(script.walk_revisions())))  # oldest first
            files = {r.revision: Path(r.path).name for r in revisions}
            done = _applied(script, set(MigrationContext.configure(conn).get_current_heads()))
            match action:
                case "up":
                    pending = [r.revision for r in revisions if r.revision not in done]
                    command.upgrade(alcfg, "head")
                    for rev in pending:
                        print(f"OK   {files[rev]}", file=out)
                    if not pending:
                        print("migrate: nothing to apply", file=out)
                case "down":
                    if not done:
                        print("migrate: nothing to roll back", file=out)
                        return
                    top = next(r.revision for r in reversed(revisions) if r.revision in done)
                    command.downgrade(alcfg, "-1")
                    print(f"OK   {files[top]} rolled back", file=out)
                case _:
                    for r in revisions:
                        print(f"{'Applied' if r.revision in done else 'Pending':<10} {files[r.revision]}", file=out)
    finally:
        engine.dispose()


def _applied(script: ScriptDirectory, heads: set[str]) -> set[str]:
    """Revisions at or below the current heads."""
    out: set[str] = set()
    for head in heads:
        out |= {r.revision for r in script.iterate_revisions(head, "base")}
    return out


class CLI:
    """The service commands. Secrets they produce (links, passwords) go only to
    files in secrets_dir with mode 0600; out gets the path."""

    def __init__(self, cfg: Config, auth: Service, out: IO[str], secrets_dir: Path = SECRETS_DIR) -> None:
        self.env = cfg.env
        self.base_url = cfg.public_url
        self.auth = auth
        self.out = out
        self.secrets_dir = secrets_dir

    def admin_first(self, login: str) -> None:
        # The folder first: an admin created with no place for the link could
        # never get it, and a second run is refused.
        self.secrets_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        tok = self.auth.create_first_admin(login)
        path = self.write_secret("first-admin.txt", f"{self.base_url}/invite/{tok}\n")
        print(
            f"The first admin's sign-in link is in {path}, valid for 7 days."
            " Open the file, pass the link on, then delete the file.",
            file=self.out,
        )

    def create_qa(self) -> None:
        """Make or refresh the QA user and write its credentials for the screen
        test driver. Rerunning sets a new password."""
        qa_allowed(self.env)
        self.secrets_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        login = "qa-user"
        password = secrets.token_urlsafe(18)
        try:
            self.auth.create_user(login, password, Role.USER)
        except ExistsError:
            u = self.auth.user_by_login(login)
            if u.role != Role.USER:
                raise RefusedError(
                    f"user {login!r} exists with role {u.role!r}: create-qa only refreshes a plain user"
                ) from None
            self.auth.set_password_with_token(self.auth.issue_reset(u.id, 0), password)
        path = self.write_secret("qa-user.json", json.dumps({"login": login, "password": password}))
        print(f"QA user credentials are in {path}.", file=self.out)

    def write_secret(self, name: str, data: str) -> Path:
        """Replace secrets_dir/name with data, readable by the owner only."""
        path = self.secrets_dir / name
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            # An existing file keeps its old mode on open; narrow it.
            os.chmod(path, 0o600)
            f.write(data)
        return path


def with_cli(cfg: Config, out: IO[str], fn: Callable[[CLI], None]) -> None:
    engine = db.open_engine(cfg.database_url, 2)
    try:
        fn(CLI(cfg, new_auth(cfg, engine), out))
    finally:
        engine.dispose()


def qa_allowed(env: str) -> None:
    if env.strip().lower() not in (ENV_DEV, ENV_TEST):
        raise RefusedError(
            f"user create-qa needs APP_ENV=dev or test, got {env!r}:"
            " a QA user with a password in a file has no place in production"
        )


def qa_database_allowed(database_url: str, remote_ok: bool) -> None:
    """The QA user goes only into a database on this machine (localhost, a
    loopback address or a unix socket) unless the human asked for another with
    --allow-remote-db. The error never shows the URL: it carries the password."""
    if remote_ok:
        return
    try:
        params = conninfo_to_dict(database_url)
    except Exception:
        raise ConfigError("user create-qa: DATABASE_URL does not parse") from None
    # libpq connects to hostaddr when it is set; an empty host or hostaddr comes from PGHOST / PGHOSTADDR
    hosts = str(params.get("host") or os.environ.get("PGHOST") or "").split(",")
    addrs = str(params.get("hostaddr") or os.environ.get("PGHOSTADDR") or "").split(",")
    for h in hosts + addrs:
        if not loopback_host(h.strip()):
            raise ConfigError(
                f"user create-qa: the database host {h.strip()!r} is not this machine; a QA user with a password"
                " in a file belongs only in a local database (add --allow-remote-db if this one really is a"
                " disposable test database)"
            )


def loopback_host(h: str) -> bool:
    if h == "" or h.startswith("/") or h.lower() == "localhost":
        return True
    try:
        ip = ipaddress.ip_address(h.removeprefix("[").removesuffix("]"))
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip.is_loopback

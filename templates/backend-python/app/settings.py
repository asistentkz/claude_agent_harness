"""Service settings from the environment; combinations unsafe in production are refused."""

import ipaddress
from collections.abc import Callable
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field

ENV_DEV = "dev"
ENV_TEST = "test"
ENV_PROD = "prod"

# Loopback by default: only the reverse proxy on the same machine reaches the
# service. In Docker the port is published on 127.0.0.1 only (see Dockerfile).
DEFAULT_LISTEN_ADDR = "127.0.0.1:8080"
DEFAULT_INTERNAL_ADDR = "127.0.0.1:9090"
DEFAULT_PUBLIC_URL = "http://localhost:8080"
DEFAULT_DB_MAX_CONNS = 25

# An HMAC key shorter than the hash output weakens the signature.
MIN_SESSION_SECRET = 32

# A reverse proxy on the same machine.
DEFAULT_TRUSTED_PROXIES = ("127.0.0.1/32", "::1/128")

type Network = ipaddress.IPv4Network | ipaddress.IPv6Network
type Getenv = Callable[[str], str]


class ConfigError(Exception):
    """A refusal caused by settings; the process exits with code 2."""


class Config(BaseModel):
    model_config = ConfigDict(frozen=True)

    # Required: "prod" on the production host, "dev" or "test" elsewhere.
    # A missing value is refused, never taken for a test host.
    env: str

    # listen_addr serves the pages and the API; internal_addr serves /readyz
    # and /metrics, which must not be reachable from outside.
    listen_addr: str = DEFAULT_LISTEN_ADDR
    internal_addr: str = DEFAULT_INTERNAL_ADDR

    # The address people open: invite links are built from it.
    public_url: str = DEFAULT_PUBLIC_URL

    # Required unless no_database is set explicitly: a forgotten variable must
    # stop the start, not run a service without data. Never printed.
    database_url: str = Field(default="", repr=False)
    no_database: bool = False
    db_max_conns: int = DEFAULT_DB_MAX_CONNS

    # Signs the pre-session CSRF cookie. Never printed.
    session_secret: str = Field(default="", repr=False)

    # The only peers whose X-Forwarded-For is believed.
    trusted_proxies: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...] = ()

    def secure_cookies(self) -> bool:
        """Only dev over plain http goes without Secure: elsewhere cookies never travel unencrypted."""
        return self.env != ENV_DEV or self.public_url.startswith("https://")

    def down_migration_allowed(self) -> bool:
        """Rolling back drops tables with data."""
        return self.env in (ENV_DEV, ENV_TEST)


def split_addr(addr: str) -> tuple[str, int]:
    """'127.0.0.1:8080' -> ('127.0.0.1', 8080); '[::1]:8080' -> ('::1', 8080); ':8080' -> every interface."""
    host, sep, port = addr.strip().rpartition(":")
    if not sep or not port.isdigit() or not 0 <= int(port) <= 65535:
        raise ValueError(addr)
    host = host.removeprefix("[").removesuffix("]")
    return host or "0.0.0.0", int(port)  # noqa: S104 - ":8080" asks for every interface, as in Go


def load(getenv: Getenv) -> Config:
    """Build the config from getenv (os.environ in the CLI, a dict in tests)."""
    env = getenv("APP_ENV").strip().lower()
    if env == "":
        raise ConfigError("APP_ENV is not set: prod on the production host, dev or test elsewhere")
    if env not in (ENV_DEV, ENV_TEST, ENV_PROD):
        raise ConfigError(f"APP_ENV: want dev, test or prod, got {env!r}")

    listen_addr = _addr(getenv, "LISTEN_ADDR", DEFAULT_LISTEN_ADDR)
    internal_addr = _addr(getenv, "INTERNAL_ADDR", DEFAULT_INTERNAL_ADDR)
    public_url = _normalize_public_url(getenv("PUBLIC_URL").strip() or DEFAULT_PUBLIC_URL)

    match v := getenv("NO_DATABASE").strip().lower():
        case "" | "false" | "0":
            no_database = False
        case "true" | "1":
            no_database = True
        case _:
            raise ConfigError(f"NO_DATABASE: want true or false, got {v!r}")

    db_max_conns = DEFAULT_DB_MAX_CONNS
    if v := getenv("DB_MAX_CONNS").strip():
        if not v.isdigit() or int(v) < 1:
            raise ConfigError(f"DB_MAX_CONNS: want a positive number, got {v!r}")
        db_max_conns = int(v)

    proxies: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    raw = getenv("TRUSTED_PROXIES")
    for p in raw.split(",") if raw else DEFAULT_TRUSTED_PROXIES:
        try:
            proxies.append(ipaddress.ip_network(p.strip(), strict=True))
        except ValueError:
            raise ConfigError(f"TRUSTED_PROXIES: {p.strip()!r} is not a CIDR (want e.g. 127.0.0.1/32)") from None

    cfg = Config(
        env=env,
        listen_addr=listen_addr,
        internal_addr=internal_addr,
        public_url=public_url,
        database_url=getenv("DATABASE_URL").strip(),
        no_database=no_database,
        db_max_conns=db_max_conns,
        session_secret=getenv("SESSION_SECRET").strip(),
        trusted_proxies=tuple(proxies),
    )
    _validate(cfg)
    return cfg


def _validate(c: Config) -> None:
    if c.database_url == "" and not c.no_database:
        raise ConfigError(
            "DATABASE_URL is not set: run init-env, or set NO_DATABASE=true if the product keeps no data of its own"
        )
    if c.database_url != "" and c.no_database:
        raise ConfigError("DATABASE_URL and NO_DATABASE=true are both set: pick one")
    # The value itself never goes into the message: it is a secret.
    if c.session_secret and len(c.session_secret) < MIN_SESSION_SECRET:
        raise ConfigError(
            f"SESSION_SECRET is shorter than {MIN_SESSION_SECRET} characters: generate a new one with init-env"
        )
    if c.env == ENV_PROD and not c.no_database and not c.session_secret:
        raise ConfigError(
            "SESSION_SECRET is not set: required with APP_ENV=prod and a database (sign-in cookies are signed with it)"
        )


def _addr(getenv: Getenv, name: str, default: str) -> str:
    value = getenv(name).strip() or default
    try:
        split_addr(value)
    except ValueError:
        raise ConfigError(f"{name}: want host:port, got {value!r}") from None
    return value


def _normalize_public_url(raw: str) -> str:
    """Scheme and host only: 'https://app.example.com/' -> 'https://app.example.com'."""
    try:
        u = urlsplit(raw)
        _ = u.port  # a bad port raises here
    except ValueError:
        raise ConfigError(f"PUBLIC_URL: want http:// or https:// with a host, got {raw!r}") from None
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ConfigError(f"PUBLIC_URL: want http:// or https:// with a host, got {raw!r}")
    if u.path.strip("/") or u.query or u.fragment or "@" in u.netloc:
        raise ConfigError(f"PUBLIC_URL: scheme and host only, without path or query, got {raw!r}")
    return f"{u.scheme}://{u.netloc.lower()}"

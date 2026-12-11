import ipaddress

import pytest

from app.settings import (
    DEFAULT_DB_MAX_CONNS,
    DEFAULT_INTERNAL_ADDR,
    DEFAULT_LISTEN_ADDR,
    Config,
    ConfigError,
    Getenv,
    load,
    split_addr,
)

SECRET = "s" * 32


def env(**kv: str) -> Getenv:
    return lambda k: kv.get(k, "")


def test_defaults_with_no_database() -> None:
    c = load(env(APP_ENV="dev", NO_DATABASE="true"))
    assert c.env == "dev"
    assert (c.listen_addr, c.internal_addr) == (DEFAULT_LISTEN_ADDR, DEFAULT_INTERNAL_ADDR)
    assert c.public_url == "http://localhost:8080"
    assert c.db_max_conns == DEFAULT_DB_MAX_CONNS
    assert c.no_database
    assert c.trusted_proxies == (ipaddress.ip_network("127.0.0.1/32"), ipaddress.ip_network("::1/128"))


def test_full_settings() -> None:
    c = load(
        env(
            APP_ENV=" PROD ",
            LISTEN_ADDR=":8081",
            INTERNAL_ADDR="[::1]:9091",
            PUBLIC_URL="https://App.Example.com/",
            DATABASE_URL="postgres://u:p@db/app",
            DB_MAX_CONNS="7",
            SESSION_SECRET=SECRET,
            TRUSTED_PROXIES="198.51.100.0/24, 203.0.113.0/24",
        )
    )
    assert c.env == "prod"
    assert c.public_url == "https://app.example.com"
    assert c.db_max_conns == 7
    assert len(c.trusted_proxies) == 2
    assert c.secure_cookies()
    assert not c.down_migration_allowed()


@pytest.mark.parametrize(
    ("values", "names"),
    [
        ({}, "APP_ENV is not set"),
        ({"APP_ENV": "staging"}, "APP_ENV: want dev, test or prod"),
        ({"APP_ENV": "dev"}, "DATABASE_URL is not set"),
        ({"APP_ENV": "dev", "NO_DATABASE": "maybe"}, "NO_DATABASE"),
        ({"APP_ENV": "dev", "NO_DATABASE": "1", "DATABASE_URL": "postgres://x/y"}, "both set"),
        ({"APP_ENV": "dev", "NO_DATABASE": "1", "DB_MAX_CONNS": "0"}, "DB_MAX_CONNS"),
        ({"APP_ENV": "dev", "NO_DATABASE": "1", "DB_MAX_CONNS": "x"}, "DB_MAX_CONNS"),
        ({"APP_ENV": "dev", "NO_DATABASE": "1", "TRUSTED_PROXIES": "nope"}, "TRUSTED_PROXIES"),
        ({"APP_ENV": "dev", "NO_DATABASE": "1", "LISTEN_ADDR": "8080"}, "LISTEN_ADDR"),
        ({"APP_ENV": "dev", "NO_DATABASE": "1", "INTERNAL_ADDR": "host:port"}, "INTERNAL_ADDR"),
        ({"APP_ENV": "dev", "NO_DATABASE": "1", "PUBLIC_URL": "ftp://x"}, "PUBLIC_URL"),
        ({"APP_ENV": "dev", "NO_DATABASE": "1", "PUBLIC_URL": "https://x/app"}, "PUBLIC_URL"),
        ({"APP_ENV": "dev", "NO_DATABASE": "1", "PUBLIC_URL": "https://u:p@x"}, "PUBLIC_URL"),
        ({"APP_ENV": "dev", "NO_DATABASE": "1", "SESSION_SECRET": "short"}, "SESSION_SECRET is shorter"),
        ({"APP_ENV": "prod", "DATABASE_URL": "postgres://x/y"}, "SESSION_SECRET is not set"),
    ],
)
def test_refusals(values: dict[str, str], names: str) -> None:
    with pytest.raises(ConfigError, match=names):
        load(env(**values))


def test_secret_value_never_in_the_error_or_repr() -> None:
    with pytest.raises(ConfigError) as e:
        load(env(APP_ENV="dev", NO_DATABASE="1", SESSION_SECRET="hunter2-short"))
    assert "hunter2" not in str(e.value)
    c = load(env(APP_ENV="dev", DATABASE_URL="postgres://u:dbpass@h/x", SESSION_SECRET=SECRET))
    assert "dbpass" not in repr(c)
    assert SECRET not in repr(c)


def test_secure_cookies_only_off_for_dev_over_http() -> None:
    assert not Config(env="dev").secure_cookies()
    assert Config(env="dev", public_url="https://x").secure_cookies()
    assert Config(env="test").secure_cookies()
    assert Config(env="prod").secure_cookies()


def test_down_migration_allowed() -> None:
    assert Config(env="dev").down_migration_allowed()
    assert Config(env="test").down_migration_allowed()
    assert not Config(env="prod").down_migration_allowed()


def test_split_addr() -> None:
    assert split_addr("127.0.0.1:8080") == ("127.0.0.1", 8080)
    assert split_addr("[::1]:9090") == ("::1", 9090)
    assert split_addr(":8080") == ("0.0.0.0", 8080)  # noqa: S104
    for bad in ("8080", "x:y", "h:70000"):
        with pytest.raises(ValueError, match=bad):
            split_addr(bad)

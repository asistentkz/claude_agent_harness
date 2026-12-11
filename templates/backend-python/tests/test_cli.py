import io
import json
import os
import stat
import sys
from pathlib import Path

import pytest
from sqlalchemy import Engine

from app import cli
from app.auth.model import AdminExistsError, Role
from app.cli import CLI, RefusedError, UsageError, loopback_host, migrate_allowed, qa_allowed, qa_database_allowed
from app.settings import Config, ConfigError, Getenv
from tests.support import make_service

LOCAL = "postgres://app:pw@127.0.0.1:5432/app"


def env(**kv: str) -> Getenv:
    return lambda k: kv.get(k, "")


def run(argv: list[str], **kv: str) -> str:
    out = io.StringIO()
    cli.run(argv, env(**kv), out)
    return out.getvalue()


@pytest.mark.parametrize(
    "argv",
    [
        ["nope"],
        ["migrate"],
        ["migrate", "sideways"],
        ["admin"],
        ["admin", "first"],
        ["user"],
        ["user", "create-qa", "--remote"],
        ["serve", "extra"],
    ],
)
def test_wrong_command_lines_are_usage_errors(argv: list[str]) -> None:
    with pytest.raises(UsageError):
        run(argv, APP_ENV="dev", NO_DATABASE="1")


def test_empty_admin_login_is_a_usage_error() -> None:
    with pytest.raises(UsageError, match="login is required"):
        run(["admin", "first", "--login", "  "], APP_ENV="dev", DATABASE_URL=LOCAL)


def test_strict_config_exits_with_code_2(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    monkeypatch.delenv("APP_ENV", raising=False)
    monkeypatch.chdir(tmp_path)  # no .env around
    assert cli.main(["migrate", "status"]) == 2
    assert "APP_ENV" in capsys.readouterr().out


def test_usage_error_exits_with_code_2(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.chdir(tmp_path)
    assert cli.main(["frobnicate"]) == 2


def test_commands_that_need_a_database_refuse_no_database() -> None:
    for argv in (["migrate", "up"], ["admin", "first", "--login", "boss"], ["user", "create-qa"]):
        with pytest.raises(ConfigError, match="needs a database"):
            run(argv, APP_ENV="dev", NO_DATABASE="1")


def test_migrate_down_refused_outside_dev_and_test() -> None:
    for e in ("prod", "", "Dev2"):
        with pytest.raises(RefusedError, match="migrate down needs APP_ENV=dev or test"):
            migrate_allowed("down", e)
    for e in ("dev", "TEST "):
        migrate_allowed("down", e)
    migrate_allowed("up", "prod")


def test_refusals_come_before_the_database() -> None:
    # A database URL that would hang if touched: the refusals must not connect.
    with pytest.raises(RefusedError):
        run(["migrate", "down"], APP_ENV="prod", DATABASE_URL="postgres://x:y@203.0.113.1/z", SESSION_SECRET="s" * 32)
    with pytest.raises(RefusedError):
        run(["user", "create-qa"], APP_ENV="prod", DATABASE_URL=LOCAL, SESSION_SECRET="s" * 32)
    with pytest.raises(ConfigError, match="not this machine"):
        run(["user", "create-qa"], APP_ENV="dev", DATABASE_URL="postgres://x:y@203.0.113.1/z")


def test_qa_only_in_dev_and_test() -> None:
    qa_allowed("dev")
    qa_allowed("test")
    for e in ("prod", "", "staging"):
        with pytest.raises(RefusedError):
            qa_allowed(e)


@pytest.mark.parametrize(
    ("url", "ok"),
    [
        (LOCAL, True),
        ("postgres://app:pw@localhost/app", True),
        ("postgres://app:pw@[::1]:5432/app", True),
        ("postgresql:///app?host=/var/run/postgresql", True),
        ("postgres://app:pw@db.example.com/app", False),
        ("postgres://app:pw@127.0.0.1,db.example.com/app", False),
    ],
)
def test_qa_database_only_local(url: str, ok: bool) -> None:
    if ok:
        qa_database_allowed(url, False)
    else:
        with pytest.raises(ConfigError) as e:
            qa_database_allowed(url, False)
        assert "pw" not in str(e.value).replace("password", "")
    qa_database_allowed(url, True)


@pytest.mark.parametrize(
    ("url", "env", "ok"),
    [
        # libpq connects to hostaddr, not host: a remote hostaddr behind host=localhost is still remote
        ("host=localhost hostaddr=203.0.113.10 dbname=app user=app password=pw", {}, False),
        ("postgresql://app:pw@localhost/app?hostaddr=127.0.0.1", {}, True),
        # an empty host or hostaddr comes from PGHOST / PGHOSTADDR, as libpq takes it
        ("dbname=app user=app password=pw", {"PGHOST": "db.example.com"}, False),
        ("dbname=app user=app password=pw", {"PGHOSTADDR": "203.0.113.10"}, False),
        ("dbname=app user=app password=pw", {"PGHOST": "localhost", "PGHOSTADDR": "127.0.0.1"}, True),
        ("dbname=app user=app password=pw", {}, True),
    ],
)
def test_qa_database_hostaddr_and_pg_env(
    url: str, env: dict[str, str], ok: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    for k in ("PGHOST", "PGHOSTADDR"):
        monkeypatch.delenv(k, raising=False)
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    if ok:
        qa_database_allowed(url, False)
    else:
        with pytest.raises(ConfigError) as e:
            qa_database_allowed(url, False)
        assert "pw" not in str(e.value).replace("password", "")
    qa_database_allowed(url, True)


def test_loopback_host() -> None:
    assert loopback_host("127.0.0.2")
    assert loopback_host("::ffff:127.0.0.1")
    assert not loopback_host("203.0.113.10")


def make_cli(tmp_path: Path) -> tuple[CLI, io.StringIO]:
    _, _, _, svc = make_service()
    out = io.StringIO()
    return CLI(Config(env="dev", database_url=LOCAL), svc, out, tmp_path / "secrets"), out


def test_admin_first_writes_the_link_to_a_file_not_stdout(tmp_path: Path) -> None:
    c, out = make_cli(tmp_path)
    c.admin_first("boss")
    f = tmp_path / "secrets" / "first-admin.txt"
    link = f.read_text(encoding="utf-8").strip()
    assert link.startswith("http://localhost:8080/invite/")
    token = link.rsplit("/", 1)[1]
    assert token not in out.getvalue()
    assert str(f) in out.getvalue()
    if sys.platform != "win32":
        assert stat.S_IMODE(os.stat(f).st_mode) == 0o600
    with pytest.raises(AdminExistsError):
        c.admin_first("second")


def test_create_qa_writes_credentials_and_refreshes_the_password(tmp_path: Path) -> None:
    c, out = make_cli(tmp_path)
    c.create_qa()
    f = tmp_path / "secrets" / "qa-user.json"
    first = json.loads(f.read_text(encoding="utf-8"))
    assert first["login"] == "qa-user"
    assert first["password"] not in out.getvalue()
    assert c.auth.login("qa-user", first["password"], "127.0.0.1", "t")
    c.create_qa()
    second = json.loads(f.read_text(encoding="utf-8"))
    assert second["password"] != first["password"]
    assert c.auth.login("qa-user", second["password"], "127.0.0.1", "t")


def test_create_qa_does_not_touch_an_admin_named_qa_user(tmp_path: Path) -> None:
    c, _ = make_cli(tmp_path)
    c.auth.create_user("qa-user", "correct horse battery", Role.ADMIN)
    with pytest.raises(RefusedError, match="plain user"):
        c.create_qa()


def test_migrate_status_up_down_against_a_real_database(pg_engine: Engine) -> None:
    url = os.environ["TEST_DATABASE_URL"]
    status = run(["migrate", "status"], APP_ENV="test", DATABASE_URL=url)
    assert "20260101000000_auth.py" in status
    assert run(["migrate", "up"], APP_ENV="test", DATABASE_URL=url).strip() in ("migrate: nothing to apply", "")

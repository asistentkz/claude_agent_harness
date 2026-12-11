import ast
import io
import re
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory

BACKEND = Path(__file__).resolve().parents[1]
VERSIONS = BACKEND / "migrations" / "versions"
NAME = re.compile(r"^(\d{14})_[a-z0-9_]+\.py$")


def files() -> list[Path]:
    found = sorted(p for p in VERSIONS.glob("*.py") if p.name != "__init__.py")
    assert found, "no migrations"
    return found


@pytest.mark.parametrize("path", files(), ids=lambda p: p.name)
def test_migration_files_are_named_by_time_and_reversible(path: Path) -> None:
    m = NAME.match(path.name)
    assert m, f"{path.name}: want <yyyymmddhhmmss>_<name>.py"
    tree = ast.parse(path.read_text(encoding="utf-8"))
    names = {n.name for n in tree.body if isinstance(n, ast.FunctionDef)}
    assert {"upgrade", "downgrade"} <= names, "every migration has upgrade and downgrade"
    revision = next(
        n.value.value
        for n in tree.body
        if isinstance(n, ast.Assign)
        and any(isinstance(t, ast.Name) and t.id == "revision" for t in n.targets)
        and isinstance(n.value, ast.Constant)
    )
    assert revision == m.group(1), "the revision id is the time in the file name"


def test_auth_tables_exist() -> None:
    sql = "\n".join(p.read_text(encoding="utf-8") for p in files()).lower()
    for table in ("users", "sessions", "login_attempts", "auth_tokens"):
        assert re.search(rf"create table (if not exists )?{table}\b", sql), f"no migration creates {table}"


def alembic_config(out: io.StringIO) -> Config:
    return Config(str(BACKEND / "alembic.ini"), stdout=out, attributes={})


def test_one_straight_line_of_revisions() -> None:
    script = ScriptDirectory.from_config(alembic_config(io.StringIO()))
    revisions = list(script.walk_revisions())
    assert len(script.get_heads()) == 1, "two heads: merge them with a new migration"
    assert {Path(r.path).name for r in revisions} == {p.name for p in files()}


def test_upgrade_and_downgrade_render_offline() -> None:
    """--sql renders the migrations without a database: the files load and both directions exist."""
    out = io.StringIO()
    cfg = alembic_config(out)
    cfg.output_buffer = out
    command.upgrade(cfg, "head", sql=True)
    up = out.getvalue()
    assert "CREATE TABLE users" in up
    assert "CREATE TABLE auth_tokens" in up
    out.seek(0)
    out.truncate()
    command.downgrade(cfg, "head:base", sql=True)
    assert "DROP TABLE users" in out.getvalue()


def test_alembic_refuses_a_database_without_the_app() -> None:
    cfg = alembic_config(io.StringIO())
    with pytest.raises(SystemExit, match="python -m app migrate"):
        command.current(cfg)

import os
import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]


def test_python_m_app_exits_2_without_app_env(tmp_path: Path) -> None:
    env = {k: v for k, v in os.environ.items() if k not in ("APP_ENV", "DATABASE_URL", "NO_DATABASE")}
    r = subprocess.run(
        [sys.executable, "-m", "app", "migrate", "status"],
        cwd=tmp_path,  # no .env around
        env={**env, "PYTHONPATH": str(BACKEND)},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert r.returncode == 2, r.stdout + r.stderr
    assert "APP_ENV" in r.stdout

"""Fallback values from .env files; the process environment always wins.

init-env writes .env in the project root and the server runs from backend/, so
the CLI passes ".env" and "../.env": a backend/.env copied from .env.example
does not hide the root one. On a server the variables come from the unit file
or the container, and a stray .env never overrides them.
"""

from pathlib import Path

from app.settings import ConfigError, Getenv


def with_env_files(getenv: Getenv, *paths: str | Path) -> Getenv:
    """getenv that falls back to every file in paths that exists, earlier first; an empty value counts as missing."""
    files = [vals for p in paths if (vals := read_env_file(Path(p))) is not None]

    def lookup(key: str) -> str:
        if v := getenv(key):
            return v
        for f in files:
            if v := f.get(key, ""):
                return v
        return ""

    return lookup


def read_env_file(path: Path) -> dict[str, str] | None:
    """KEY=value lines; None when the file does not exist."""
    try:
        text = path.read_text(encoding="utf-8-sig")  # -sig: a byte order mark from a Windows editor
    except FileNotFoundError:
        return None
    vals: dict[str, str] = {}
    for n, raw in enumerate(text.splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        line = line.removeprefix("export ")
        key, sep, value = line.partition("=")
        if not sep:
            # The line is not printed: it may hold a secret.
            raise ConfigError(f"{path}:{n}: want KEY=value")
        value = value.strip()
        if len(value) >= 2 and value[0] in "\"'" and value[-1] == value[0]:
            value = value[1:-1]
        vals[key.strip()] = value
    return vals

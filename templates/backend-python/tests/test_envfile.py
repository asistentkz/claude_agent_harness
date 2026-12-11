from pathlib import Path

import pytest

from app.envfile import read_env_file, with_env_files
from app.settings import ConfigError


def test_env_file_fills_only_what_the_process_lacks(tmp_path: Path) -> None:
    f = tmp_path / ".env"
    f.write_text("# comment\nA=from-file\nB='quoted'\nexport C=\"dq\"\nE=\n", encoding="utf-8")
    process = {"A": "from-process", "E": ""}
    get = with_env_files(lambda k: process.get(k, ""), f)
    assert get("A") == "from-process"
    assert get("B") == "quoted"
    assert get("C") == "dq"
    assert get("E") == ""
    assert get("MISSING") == ""


def test_env_files_are_all_read_earlier_first(tmp_path: Path) -> None:
    (tmp_path / "one").write_text("A=1\n", encoding="utf-8")
    (tmp_path / "two").write_text("A=2\nB=2\n", encoding="utf-8")
    get = with_env_files(lambda k: "", tmp_path / "one", tmp_path / "missing", tmp_path / "two")
    assert (get("A"), get("B")) == ("1", "2")


def test_bad_line_does_not_leak_it(tmp_path: Path) -> None:
    f = tmp_path / ".env"
    f.write_text("OK=1\nhunter2-no-equals\n", encoding="utf-8")
    with pytest.raises(ConfigError) as e:
        read_env_file(f)
    assert ":2:" in str(e.value)
    assert "hunter2" not in str(e.value)


def test_byte_order_mark_is_ignored(tmp_path: Path) -> None:
    f = tmp_path / ".env"
    f.write_bytes("﻿APP_ENV=dev\n".encode())
    assert read_env_file(f) == {"APP_ENV": "dev"}


def test_missing_file_is_none(tmp_path: Path) -> None:
    assert read_env_file(tmp_path / "nope") is None

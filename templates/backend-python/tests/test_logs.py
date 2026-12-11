import io
import json
import logging
from collections.abc import Iterator

import pytest

from app import logs


@pytest.fixture
def stream() -> Iterator[io.StringIO]:
    root = logging.getLogger()
    saved = root.handlers[:], root.level
    out = io.StringIO()
    logs.setup(out)
    yield out
    root.handlers, root.level = saved[0], saved[1]


def test_one_json_object_per_line(stream: io.StringIO) -> None:
    logs.info("started", addr="127.0.0.1:8080", n=3)
    logs.warn("odd", msg="field named like a key")
    try:
        raise ValueError("boom")
    except ValueError as exc:
        logs.error("failed", exc_info=exc)
    lines = [json.loads(line) for line in stream.getvalue().splitlines()]
    assert lines[0]["msg"] == "started"
    assert lines[0]["level"] == "INFO"
    assert (lines[0]["addr"], lines[0]["n"]) == ("127.0.0.1:8080", 3)
    assert lines[1]["msg"] == "odd"
    assert lines[1]["field_msg"] == "field named like a key"
    assert "ValueError: boom" in lines[2]["stack"]


def test_other_loggers_write_json_too(stream: io.StringIO) -> None:
    logging.getLogger("uvicorn.error").info("Started server process [%d]", 42)
    assert json.loads(stream.getvalue())["msg"] == "Started server process [42]"

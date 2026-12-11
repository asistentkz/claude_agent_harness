"""JSON logs to stdout, one object per line.

Secrets never go in: log ids and masks, not passwords, tokens or connection strings.
"""

import datetime as dt
import json
import logging
import sys
from typing import IO, Any

_log = logging.getLogger("app")

# Keys the formatter writes itself: a field with the same name must not overwrite them.
_RESERVED = frozenset({"time", "level", "msg", "logger", "stack"})


class JSONFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        out: dict[str, Any] = {
            "time": dt.datetime.fromtimestamp(record.created, dt.UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "msg": record.getMessage(),
            "logger": record.name,
        }
        fields = getattr(record, "fields", None)
        if isinstance(fields, dict):
            for k, v in fields.items():
                out[f"field_{k}" if k in _RESERVED else k] = v
        if record.exc_info:
            out["stack"] = self.formatException(record.exc_info)
        return json.dumps(out, ensure_ascii=False, default=str)


def setup(stream: IO[str] | None = None, level: int = logging.INFO) -> None:
    """Every logger, uvicorn's included, writes JSON to stream (stdout by default)."""
    handler = logging.StreamHandler(stream or sys.stdout)
    handler.setFormatter(JSONFormatter())
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(level)


def info(message: str, /, **fields: Any) -> None:
    _log.info(message, extra={"fields": fields})


def warn(message: str, /, **fields: Any) -> None:
    _log.warning(message, extra={"fields": fields})


def error(message: str, /, *, exc_info: BaseException | None = None, **fields: Any) -> None:
    _log.error(message, exc_info=exc_info, extra={"fields": fields})

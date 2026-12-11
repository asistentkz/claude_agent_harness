import os
from collections.abc import Iterator

import pytest
from sqlalchemy import Engine

from app import db


@pytest.fixture
def pg_engine() -> Iterator[Engine]:
    """A disposable PostgreSQL with migrations applied (ah-check runs migrate up
    on TEST_DATABASE_URL before the tests). Without it the test is skipped."""
    url = os.environ.get("TEST_DATABASE_URL", "")
    if not url:
        pytest.skip("TEST_DATABASE_URL is not set")
    engine = db.open_engine(url, 8)
    yield engine
    engine.dispose()

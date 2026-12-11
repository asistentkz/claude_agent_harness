"""End-to-end tests against a running product: run.mjs test --e2e passes its
address in E2E_BASE_URL. Add a test here for every path a person walks through."""

import os

import httpx
import pytest

BASE = os.environ.get("E2E_BASE_URL", "").rstrip("/")


@pytest.fixture
def base() -> str:
    if not BASE:
        pytest.skip("E2E_BASE_URL is not set")
    return BASE


def test_alive(base: str) -> None:
    r = httpx.get(f"{base}/healthz", timeout=10)
    assert r.status_code == 200
    assert r.headers["x-content-type-options"] == "nosniff"


def test_service_routes_are_not_public(base: str) -> None:
    for path in ("/readyz", "/metrics"):
        assert httpx.get(f"{base}{path}", timeout=10).status_code == 404, path

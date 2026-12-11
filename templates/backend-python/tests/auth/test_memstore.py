import pytest

from app.auth.store import Store
from tests.auth.memstore import MemStore
from tests.auth.store_suite import StoreSuite


def test_memstore_is_a_store() -> None:
    store: Store = MemStore()  # mypy checks the double against the contract
    assert store.has_admin() is False


class TestMemStore(StoreSuite):
    @pytest.fixture
    def store(self) -> MemStore:
        return MemStore()

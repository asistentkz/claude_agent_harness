import pytest

from app.auth.model import WeakPasswordError
from app.auth.passwords import check_password, normalize_login


def test_normalize_login() -> None:
    assert normalize_login("  Boss@Example.COM ") == "boss@example.com"


@pytest.mark.parametrize(
    ("login", "password", "reason"),
    [
        ("anna", "short", "12 to 128"),
        ("anna", "x" * 129, "12 to 128"),
        ("anna", "password1234", "too common"),
        ("anna", "QWERTY123456", "too common"),
        ("anna", "zzzzzzzzzzzzzz", "too common"),
        ("anna", "пароль123456", "too common"),
        ("long-login-name", "  Long-Login-Name ", "equals the login"),
    ],
)
def test_weak_passwords(login: str, password: str, reason: str) -> None:
    with pytest.raises(WeakPasswordError, match=reason):
        check_password(login, password)


@pytest.mark.parametrize("password", ["correct horse battery", "Зелёный кактус 7", "a" * 11 + "b"])
def test_good_passwords_need_no_composition_rules(password: str) -> None:
    check_password("anna", password)

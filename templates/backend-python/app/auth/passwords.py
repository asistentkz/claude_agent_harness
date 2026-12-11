"""Password policy of the guide: 12 to 128 characters, no composition rules,
not a frequent password, not the login itself."""

from app.auth.model import MAX_PASSWORD, MIN_PASSWORD, WeakPasswordError

# Frequent choices that pass the length rule. Shorter ones are refused by length already.
COMMON_PASSWORDS = frozenset(
    {
        "password1234", "password12345", "password123!", "passwordpassword", "password1password",
        "123456789012", "1234567890123", "12345678901234", "123456123456", "123123123123",
        "111111111111", "000000000000", "121212121212", "987654321098", "123456654321",
        "qwertyuiop12", "qwertyuiopas", "qwerty123456", "qwertyqwerty", "1q2w3e4r5t6y",
        "1qaz2wsx3edc", "zaq12wsxcde3", "qazwsxedcrfv", "asdfghjkl123", "zxcvbnm12345",
        "abcdefghijkl", "abc123abc123", "aaaaaaaaaaaa", "iloveyou1234", "letmein12345",
        "welcome12345", "changeme1234", "adminadmin12", "administrator", "administrator1",
        "masterpassword", "trustno1trustno1", "monkey123456", "dragon123456", "football1234",
        "baseball1234", "sunshine1234", "princess1234", "superman1234", "starwars1234",
        "computer1234", "internet1234", "secret123456", "default12345", "testtesttest",
        "йцукенгшщзхъ", "пароль123456", "парольпароль", "qwertyйцукен",
    }
)  # fmt: skip


def normalize_login(login: str) -> str:
    """'  Boss@Example.COM ' -> 'boss@example.com'."""
    return login.strip().lower()


def check_password(login: str, password: str) -> None:
    """Raise WeakPasswordError with a reason safe to show."""
    n = len(password)
    if n < MIN_PASSWORD or n > MAX_PASSWORD:
        raise WeakPasswordError(f"must be {MIN_PASSWORD} to {MAX_PASSWORD} characters")
    if password.lower() in COMMON_PASSWORDS or len(set(password)) == 1:
        raise WeakPasswordError("too common")
    if login and normalize_login(password) == normalize_login(login):
        raise WeakPasswordError("equals the login")

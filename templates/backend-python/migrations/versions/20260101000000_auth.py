"""Sign-in tables (guides/auth.md, section 2): the same DDL in every stack of the kit.

Secrets are stored only as hashes: password_hash is argon2id, token_hash is
SHA-256 of the token. An applied migration is never edited: a change is a new file.
"""

from alembic import op

revision = "20260101000000"
down_revision = None
branch_labels = None
depends_on = None

UP = """
CREATE TABLE users (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    login         text        NOT NULL UNIQUE CHECK (login <> '' AND login = lower(btrim(login))),
    -- Empty until the person sets a password through an invite link.
    password_hash text        NOT NULL DEFAULT '',
    role          text        NOT NULL CHECK (role IN ('admin', 'user')),
    disabled_at   timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    token_hash   text        NOT NULL UNIQUE,
    user_id      bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    csrf_token   text        NOT NULL,
    created_at   timestamptz NOT NULL,
    last_seen_at timestamptz NOT NULL,
    expires_at   timestamptz NOT NULL,
    ip           text        NOT NULL DEFAULT '',
    user_agent   text        NOT NULL DEFAULT ''
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

CREATE TABLE login_attempts (
    login             text        NOT NULL,
    ip                text        NOT NULL,
    failed_count      integer     NOT NULL DEFAULT 0,
    window_started_at timestamptz,
    blocked_until     timestamptz,
    -- Blocks in a row: each next block lasts twice as long.
    blocks            integer     NOT NULL DEFAULT 0,
    PRIMARY KEY (login, ip)
);

CREATE TABLE auth_tokens (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind       text        NOT NULL CHECK (kind IN ('invite', 'reset')),
    token_hash text        NOT NULL UNIQUE,
    user_id    bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    used_at    timestamptz,
    created_by bigint      REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_tokens_open_idx ON auth_tokens (user_id, kind) WHERE used_at IS NULL;
CREATE INDEX auth_tokens_expires_at_idx ON auth_tokens (expires_at);
"""

DOWN = """
DROP TABLE auth_tokens;
DROP TABLE login_attempts;
DROP TABLE sessions;
DROP TABLE users;
"""


def upgrade() -> None:
    op.execute(UP)


def downgrade() -> None:
    op.execute(DOWN)

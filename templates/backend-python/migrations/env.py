"""Alembic entry point. The connection comes from `python -m app migrate`, which
checks APP_ENV and DATABASE_URL first; run directly against a database, alembic
is refused. Offline mode (--sql) only prints the SQL and touches nothing."""

from alembic import context

if context.is_offline_mode():
    context.configure(dialect_name="postgresql", literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()
else:
    connection = context.config.attributes.get("connection")
    if connection is None:
        raise SystemExit(
            "run migrations through `python -m app migrate up|down|status`:"
            " it checks APP_ENV (down only in dev and test)"
        )
    context.configure(connection=connection, target_metadata=None, transaction_per_migration=True)
    with context.begin_transaction():
        context.run_migrations()

import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config

from app.config import settings
from app.db.base import Base
import app.db.models  # noqa: F401 — register all models with Base.metadata

# Alembic Config object
config = context.config

# Set the SQLAlchemy URL from application settings
config.set_main_option("sqlalchemy.url", settings.database_url)

# Logging
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# MetaData for autogenerate support
target_metadata = Base.metadata

# Serializes concurrent `alembic upgrade head` runs across containers (e.g.,
# ECS tasks booting simultaneously). The first acquirer runs migrations;
# others block on the lock, then find the DB already at head and exit. The
# integer is arbitrary — it just needs to be the same across all callers.
ALEMBIC_LOCK_KEY = 8472639501


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode — emits SQL to stdout."""
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    # Session-level (not xact-level) so the lock spans the entire alembic
    # run regardless of how alembic groups its internal transactions.
    # Auto-released on connection close; explicit unlock for tidiness.
    connection.exec_driver_sql(f"SELECT pg_advisory_lock({ALEMBIC_LOCK_KEY})")
    connection.commit()
    try:
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()
    finally:
        connection.exec_driver_sql(f"SELECT pg_advisory_unlock({ALEMBIC_LOCK_KEY})")
        connection.commit()


async def run_async_migrations() -> None:
    """Run migrations in 'online' mode with an async engine."""
    # Temporary: RDS IAM auth path — see app/db/iam_auth.py and the removal
    # checklist. The listener handles token refresh; migrations run well
    # inside the 15-min token TTL.
    if settings.db_iam_auth:
        from app.db.iam_auth import build_iam_url
        config.set_main_option("sqlalchemy.url", build_iam_url())

    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    if settings.db_iam_auth:
        from app.db.iam_auth import attach_token_refresh
        attach_token_refresh(connectable.sync_engine)

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def run_migrations_online() -> None:
    """Entry point for online migrations — delegates to async runner."""
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()

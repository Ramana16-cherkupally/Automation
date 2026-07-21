import logging
from typing import AsyncGenerator

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.config import settings

logger = logging.getLogger(__name__)

if settings.db_iam_auth:
    # Temporary: RDS IAM auth path. Remove this branch (and app/db/iam_auth.py)
    # when standard password-based RDS is available.
    # NOTE: db_pool_recycle MUST stay < 900s while db_iam_auth=True — IAM
    # tokens expire after 15 minutes and recycled connections get a fresh one.
    from app.db.iam_auth import attach_token_refresh, build_iam_url

    engine = create_async_engine(
        build_iam_url(),
        pool_size=settings.db_pool_size,
        max_overflow=settings.db_max_overflow,
        pool_recycle=settings.db_pool_recycle,
        pool_pre_ping=True,
        echo=settings.environment == "local",
    )
    attach_token_refresh(engine.sync_engine)
else:
    engine = create_async_engine(
        settings.database_url,
        pool_size=settings.db_pool_size,
        max_overflow=settings.db_max_overflow,
        pool_recycle=settings.db_pool_recycle,
        echo=settings.environment == "local",
    )

async_session_factory = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI dependency that yields an async database session."""
    async with async_session_factory() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise


async def init_db() -> None:
    """Create all tables. Call on application startup."""
    from app.db.base import Base
    import app.db.models  # type: ignore # noqa: F401 — register models with Base metadata

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    logger.info("Database tables created / verified")


async def close_db() -> None:
    """Dispose of the connection pool. Call on application shutdown."""
    await engine.dispose()
    logger.info("Database connection pool closed")

"""Temporary: RDS IAM database-auth helpers.

The whole file is the unit of removal — delete it and drop the
`if settings.db_iam_auth:` branches in app/db/session.py and alembic/env.py
to revert to standard password auth. See the removal checklist in the PR.
"""
import boto3
from sqlalchemy import event
from sqlalchemy.engine import Engine

from app.config import settings

_rds_client = None


def _client():
    global _rds_client
    if _rds_client is None:
        _rds_client = boto3.client("rds", region_name=settings.aws_region)
    return _rds_client


def build_iam_url() -> str:
    # Password is a placeholder; the do_connect listener replaces it with a
    # fresh IAM token before each new asyncpg connection, so this value never
    # reaches Postgres.
    return (
        f"postgresql+asyncpg://{settings.db_iam_user}:placeholder@"
        f"{settings.db_iam_host}:{settings.db_iam_port}/{settings.db_iam_dbname}"
    )


def attach_token_refresh(sync_engine: Engine) -> None:
    @event.listens_for(sync_engine, "do_connect")
    def _provide_token(dialect, conn_rec, cargs, cparams):
        cparams["password"] = _client().generate_db_auth_token(
            DBHostname=settings.db_iam_host,
            Port=settings.db_iam_port,
            DBUsername=settings.db_iam_user,
        )
        cparams["ssl"] = settings.db_iam_ssl_mode

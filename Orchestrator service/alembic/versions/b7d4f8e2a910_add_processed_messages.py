"""add processed_messages idempotency table

Revision ID: b7d4f8e2a910
Revises: a1c2e3d4f5b6
Create Date: 2026-06-12 12:00:00.000000

One row per terminally-processed inbox message (keyed by trace_id) so SQS
at-least-once redeliveries are skipped instead of re-running the pipeline
and sending the customer a duplicate reply.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'b7d4f8e2a910'
down_revision: Union[str, None] = 'a1c2e3d4f5b6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'processed_messages',
        sa.Column('trace_id', sa.String(length=36), primary_key=True),
        sa.Column('ticket_id', sa.String(length=64), nullable=True),
        sa.Column('outcome', sa.String(length=64), nullable=False),
        sa.Column(
            'processed_at',
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )
    op.create_index(
        'ix_processed_messages_ticket_id',
        'processed_messages',
        ['ticket_id'],
    )


def downgrade() -> None:
    op.drop_index('ix_processed_messages_ticket_id', table_name='processed_messages')
    op.drop_table('processed_messages')

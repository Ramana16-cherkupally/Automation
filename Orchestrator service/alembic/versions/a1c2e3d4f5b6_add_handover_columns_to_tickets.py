"""add handover columns to tickets

Revision ID: a1c2e3d4f5b6
Revises: f1b6e3d72504
Create Date: 2026-05-29 10:00:00.000000

Adds is_handed_over, handed_over_at, and handed_over_reason columns so the
orchestrator can track when a ticket has been handed over to human agents
and stop processing its follow-up threads.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'a1c2e3d4f5b6'
down_revision: Union[str, None] = 'f1b6e3d72504'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'tickets',
        sa.Column(
            'is_handed_over',
            sa.Boolean(),
            nullable=False,
            server_default=sa.text('false'),
        ),
    )
    op.add_column(
        'tickets',
        sa.Column(
            'handed_over_at',
            sa.DateTime(timezone=True),
            nullable=True,
        ),
    )
    op.add_column(
        'tickets',
        sa.Column(
            'handed_over_reason',
            sa.String(length=128),
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column('tickets', 'handed_over_reason')
    op.drop_column('tickets', 'handed_over_at')
    op.drop_column('tickets', 'is_handed_over')

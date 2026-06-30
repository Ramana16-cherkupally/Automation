"""create zoho ticket tables (tickets, ticket_threads, trace_id_mapping)

Revision ID: f1b6e3d72504
Revises: d2e8a14f0c93
Create Date: 2026-05-19 20:15:00.000000

These tables were previously created by the ingestion service via
``Base.metadata.create_all`` at startup. Moving creation here so the
orchestrator is the sole owner of schema migrations. Ingestion keeps
its own model copies for read/write but no longer runs DDL.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'f1b6e3d72504'
down_revision: Union[str, None] = 'd2e8a14f0c93'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'tickets',
        sa.Column('id', sa.Integer(), nullable=False, autoincrement=True),
        sa.Column('zoho_ticket_id', sa.String(length=64), nullable=False),
        sa.Column('ticket_number', sa.String(length=64), nullable=True),
        sa.Column('subject', sa.String(length=512), nullable=True),
        sa.Column('customer_email', sa.String(length=256), nullable=True),
        sa.Column('customer_name', sa.String(length=256), nullable=True),
        sa.Column('channel', sa.String(length=64), nullable=True),
        sa.Column('department_id', sa.String(length=64), nullable=True),
        sa.Column('thread_content', sa.Text(), nullable=True),
        sa.Column('thread_summary', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True),
                  server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True),
                  server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(
        'ix_tickets_zoho_ticket_id', 'tickets', ['zoho_ticket_id'], unique=True,
    )

    op.create_table(
        'ticket_threads',
        sa.Column('id', sa.Integer(), nullable=False, autoincrement=True),
        sa.Column('zoho_thread_id', sa.String(length=64), nullable=False),
        sa.Column('zoho_ticket_id', sa.String(length=64), nullable=False),
        sa.Column('trace_id', sa.String(length=36), nullable=True),
        sa.Column('direction', sa.String(length=32), nullable=True),
        sa.Column('channel', sa.String(length=64), nullable=True),
        sa.Column('author_email', sa.String(length=256), nullable=True),
        sa.Column('author_name', sa.String(length=256), nullable=True),
        sa.Column('author_type', sa.String(length=64), nullable=True),
        sa.Column('content', sa.Text(), nullable=True),
        sa.Column('summary', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True),
                  server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(
        'ix_ticket_threads_zoho_thread_id', 'ticket_threads',
        ['zoho_thread_id'], unique=True,
    )
    op.create_index(
        'ix_ticket_threads_zoho_ticket_id', 'ticket_threads',
        ['zoho_ticket_id'], unique=False,
    )
    op.create_index(
        'ix_ticket_threads_trace_id', 'ticket_threads',
        ['trace_id'], unique=False,
    )

    op.create_table(
        'trace_id_mapping',
        sa.Column('ticket_id', sa.String(length=64), nullable=False),
        sa.Column('trace_id', sa.String(length=36), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True),
                  server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint('ticket_id'),
    )


def downgrade() -> None:
    op.drop_table('trace_id_mapping')
    op.drop_index('ix_ticket_threads_trace_id', table_name='ticket_threads')
    op.drop_index('ix_ticket_threads_zoho_ticket_id', table_name='ticket_threads')
    op.drop_index('ix_ticket_threads_zoho_thread_id', table_name='ticket_threads')
    op.drop_table('ticket_threads')
    op.drop_index('ix_tickets_zoho_ticket_id', table_name='tickets')
    op.drop_table('tickets')

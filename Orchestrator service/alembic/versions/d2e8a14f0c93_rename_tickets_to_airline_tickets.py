"""rename tickets to airline_tickets

Revision ID: d2e8a14f0c93
Revises: cc1aaed09555
Create Date: 2026-05-19 19:55:00.000000

Resolves a tablename collision with the ingestion service, which owns
its own ``tickets`` table for Zoho Desk support tickets. The orchestrator's
``tickets`` table represents airline tickets (PNR / seat / cancel-key) and
is renamed to ``airline_tickets``. The FK from ``boarding_passes.ticket_id``
is repointed to ``airline_tickets.id``.
"""
from typing import Sequence, Union

from alembic import op


revision: str = 'd2e8a14f0c93'
down_revision: Union[str, None] = 'cc1aaed09555'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.rename_table('tickets', 'airline_tickets')
    op.execute('ALTER INDEX tickets_pkey RENAME TO airline_tickets_pkey')
    op.execute(
        'ALTER TABLE airline_tickets '
        'RENAME CONSTRAINT tickets_passenger_id_fkey '
        'TO airline_tickets_passenger_id_fkey'
    )
    op.execute(
        'ALTER TABLE boarding_passes '
        'RENAME CONSTRAINT boarding_passes_ticket_id_fkey '
        'TO boarding_passes_airline_ticket_id_fkey'
    )


def downgrade() -> None:
    op.execute(
        'ALTER TABLE boarding_passes '
        'RENAME CONSTRAINT boarding_passes_airline_ticket_id_fkey '
        'TO boarding_passes_ticket_id_fkey'
    )
    op.execute(
        'ALTER TABLE airline_tickets '
        'RENAME CONSTRAINT airline_tickets_passenger_id_fkey '
        'TO tickets_passenger_id_fkey'
    )
    op.execute('ALTER INDEX airline_tickets_pkey RENAME TO tickets_pkey')
    op.rename_table('airline_tickets', 'tickets')

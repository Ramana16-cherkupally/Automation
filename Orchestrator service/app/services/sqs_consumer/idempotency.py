"""Per-message idempotency guard for the inbox queue.

SQS is at-least-once: a successfully processed message can be redelivered
when the delete fails or the visibility timeout expires mid-flight. The
guard keys on the envelope trace_id (minted once per webhook by the
ingestion service, stable across redeliveries) and skips messages whose
trace_id already reached a terminal outcome — preventing duplicate Bedrock
runs and, critically, duplicate replies to the customer.

Both helpers are best-effort and fail open: a DB hiccup must never block
or re-queue a message on its own. The residual window — two deliveries of
the same message in flight *simultaneously* — is not covered; with a 120s
visibility timeout and ~20s typical processing it requires a stalled first
attempt, and closing it would need row locking that isn't worth the
complexity yet.
"""
from __future__ import annotations

import logging
from typing import Optional

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.db.models.processed_message import ProcessedMessage
from app.db.session import async_session_factory
from app.services.logging import TraceLogger

logger = logging.getLogger(__name__)

# Outcomes that must not be reprocessed on redelivery. PROCESSING_FAILURE is
# deliberately absent: transient failures rely on SQS redelivery to retry.
TERMINAL_OUTCOMES = frozenset(
    {
        "SUCCESS",
        "HANDOVER_FOLLOWUP_ALERTED",
        "VALIDATION_FAILURE",
        "CLASSIFICATION_FAILURE",
        "OUT_OF_SCOPE",
        "INTERNATIONAL",
    }
)


async def get_processed_outcome(tl: TraceLogger, trace_id: str) -> Optional[str]:
    """Return the recorded terminal outcome for trace_id, or None if unseen."""
    try:
        async with async_session_factory() as session:
            stmt = select(ProcessedMessage.outcome).where(
                ProcessedMessage.trace_id == trace_id
            )
            result = await session.execute(stmt)
            return result.scalar()
    except Exception as e:
        tl.warning(
            step="IDEMPOTENCY.CHECK_FAILED",
            message="Could not check processed_messages; proceeding (fail-open)",
            data={"trace_id": trace_id, "error": f"{type(e).__name__}: {e}"},
        )
        return None


async def mark_processed(
    tl: TraceLogger,
    trace_id: str,
    ticket_id: Optional[str],
    outcome: str,
) -> None:
    """Record a terminal outcome for trace_id. Best-effort; never raises."""
    try:
        async with async_session_factory() as session:
            stmt = (
                pg_insert(ProcessedMessage)
                .values(trace_id=trace_id, ticket_id=ticket_id, outcome=outcome)
                .on_conflict_do_nothing(index_elements=["trace_id"])
            )
            await session.execute(stmt)
            await session.commit()
    except Exception as e:
        tl.warning(
            step="IDEMPOTENCY.RECORD_FAILED",
            message="Could not record processed message; a redelivery would reprocess",
            data={
                "trace_id": trace_id,
                "outcome": outcome,
                "error": f"{type(e).__name__}: {e}",
            },
        )

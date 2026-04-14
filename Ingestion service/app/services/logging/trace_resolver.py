import logging
import time

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import TraceIdMapping
from app.services.logging.trace_logger import TraceLogger

logger = logging.getLogger(__name__)


async def resolve_trace_id(ticket_id: str, provisional_trace_id: str, db: AsyncSession, tl: TraceLogger) -> str:
    """
    Look up an existing trace_id for this ticket. If not found, insert the
    provisional trace_id as the real one. Returns the resolved trace_id.
    """
    start = time.perf_counter()
    try:
        result = await db.execute(
            select(TraceIdMapping).where(TraceIdMapping.ticket_id == ticket_id)
        )
        mapping = result.scalar_one_or_none()
        latency_ms = int((time.perf_counter() - start) * 1000)

        if mapping:
            tl.info(
                step="TRACE_ID_RESOLVE",
                message="Existing trace_id found in trace_id_mapping",
                data={
                    "ticket_id": ticket_id,
                    "resolved_trace_id": mapping.trace_id,
                    "provisional_trace_id_discarded": True,
                },
                api_call={
                    "service": "aurora",
                    "operation": "SELECT",
                    "table": "trace_id_mapping",
                    "request": {"key": {"ticket_id": ticket_id}},
                    "response": {"found": True, "trace_id": mapping.trace_id},
                    "latency_ms": latency_ms,
                    "status": "SUCCESS",
                },
            )
            return mapping.trace_id

        # Not found — insert provisional as the real trace_id
        new_mapping = TraceIdMapping(ticket_id=ticket_id, trace_id=provisional_trace_id)
        db.add(new_mapping)
        await db.flush()
        insert_latency = int((time.perf_counter() - start) * 1000)

        tl.info(
            step="TRACE_ID_RESOLVE",
            message="No existing trace_id. Provisional trace_id persisted as real.",
            data={
                "ticket_id": ticket_id,
                "resolved_trace_id": provisional_trace_id,
                "provisional_trace_id_discarded": False,
            },
            api_call={
                "service": "aurora",
                "operation": "INSERT",
                "table": "trace_id_mapping",
                "request": {"ticket_id": ticket_id, "trace_id": provisional_trace_id},
                "response": {"inserted": True},
                "latency_ms": insert_latency,
                "status": "SUCCESS",
            },
        )
        return provisional_trace_id

    except Exception as e:
        latency_ms = int((time.perf_counter() - start) * 1000)
        tl.error(
            step="TRACE_ID_RESOLVE",
            message="trace_id_mapping lookup/insert failed",
            data={"ticket_id": ticket_id},
            api_call={
                "service": "aurora",
                "operation": "SELECT/INSERT",
                "table": "trace_id_mapping",
                "request": {"key": {"ticket_id": ticket_id}},
                "response": None,
                "latency_ms": latency_ms,
                "status": "ERROR",
                "error": {"type": type(e).__name__, "message": str(e)},
            },
        )
        raise

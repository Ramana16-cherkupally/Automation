import logging
import sys
import traceback
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

_logger = logging.getLogger("trace")

_LEVEL_MAP = {
    "INFO": logging.INFO,
    "ERROR": logging.ERROR,
    "WARNING": logging.WARNING,
    "DEBUG": logging.DEBUG,
}


class TraceLogger:
    """
    Structured in-memory logger that buffers log entries per invocation.
    Logs are flushed to S3 at the end of the request lifecycle.
    """

    def __init__(
        self,
        service: str = "orchestrator-service",
        environment: str = "dev",
        invocation_id: Optional[str] = None,
        trace_id: Optional[str] = None,
    ):
        # The trace_id is minted by the ingestion service and propagated through
        # the SQS envelopes. We mint a fresh one only as a fallback (e.g. when a
        # message arrives without a trace_id, which would indicate a bug upstream).
        self.trace_id: str = trace_id or str(uuid.uuid4())
        self.service: str = service
        self.environment: str = environment
        self.invocation_id: str = invocation_id or str(uuid.uuid4())
        self.started_at: datetime = datetime.now(timezone.utc)
        self.ended_at: Optional[datetime] = None
        self.outcome: Optional[str] = None
        self.ticket_id: Optional[str] = None
        self.error_summary: Optional[str] = None
        self.data: Optional[dict[str, Any]] = None
        self._seq: int = 0
        self._logs: list[dict[str, Any]] = []

    def log(
        self,
        level: str,
        step: str,
        message: str,
        data: Optional[dict[str, Any]] = None,
        api_call: Optional[dict[str, Any]] = None,
    ) -> None:
        self._seq += 1
        entry: dict[str, Any] = {
            "seq": self._seq,
            "timestamp": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
            "level": level,
            "step": step,
            "message": message,
        }
        py_level = _LEVEL_MAP.get(level, logging.INFO)
        if data is not None:
            entry["data"] = data
        if api_call is not None:
            entry["api_call"] = api_call
        # When a WARNING/ERROR is logged from inside an `except` block, snapshot
        # the active exception's traceback into the S3 entry so the trace alone
        # is enough to debug — call sites don't need to pass it explicitly.
        if py_level >= logging.WARNING:
            exc = sys.exc_info()[1]
            if exc is not None:
                entry["exception"] = "".join(
                    traceback.format_exception(type(exc), exc, exc.__traceback__)
                )
        self._logs.append(entry)

        # Emit to terminal/CloudWatch. Full `data` is echoed only in local, or
        # for WARNING/ERROR in any environment — INFO breadcrumbs stay one line
        # so CloudWatch ingestion stays cheap; full payloads live in the S3 trace.
        echo_data = data if (self.environment == "local" or py_level >= logging.WARNING) else None
        extra = f" | data={echo_data}" if echo_data else ""
        _logger.log(py_level, "[%s] [%s] %s%s", self.trace_id[:8], step, message, extra)

    def info(self, step: str, message: str, **kwargs: Any) -> None:
        self.log("INFO", step, message, **kwargs)

    def error(self, step: str, message: str, **kwargs: Any) -> None:
        self.log("ERROR", step, message, **kwargs)

    def debug(self, step: str, message: str, data: Optional[dict[str, Any]] = None) -> None:
        """Debug logs go to terminal/CloudWatch only — not buffered for S3."""
        extra = f" | data={data}" if data else ""
        _logger.debug("[%s] [%s] %s%s", self.trace_id[:8], step, message, extra)

    def warning(self, step: str, message: str, **kwargs: Any) -> None:
        self.log("WARNING", step, message, **kwargs)

    def finalize(self, outcome: str, error_summary: Optional[str] = None) -> None:
        self.ended_at = datetime.now(timezone.utc)
        self.outcome = outcome
        self.error_summary = error_summary

    def to_dict(self) -> dict[str, Any]:
        ended = self.ended_at or datetime.now(timezone.utc)
        duration_ms = int((ended - self.started_at).total_seconds() * 1000)

        result: dict[str, Any] = {
            "metadata": {
                "trace_id": self.trace_id,
                "service": self.service,
                "invocation_id": self.invocation_id,
                "started_at": self.started_at.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                "ended_at": ended.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                "duration_ms": duration_ms,
                "outcome": self.outcome,
                "ticket_id": self.ticket_id,
                "error_summary": self.error_summary,
            },
            "logs": self._logs,
        }
        if self.data is not None:
            result["data"] = self.data
        return result

    def s3_key(self) -> str:
        """Generate the S3 object key for this log file.

        Format: {env}/logs/{ticket_id|unauthorised-requests}/{trace_id}/{service}/{timestamp}.json
        Requests without a ticket_id (e.g. failed JWT/auth upstream) are bucketed
        under `unauthorised-requests/` so they remain inspectable without polluting
        per-ticket folders.
        """
        timestamp = (self.ended_at or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%S%f")[:-3] + "Z"
        bucket = self.ticket_id or "unauthorised-requests"
        return f"{self.environment}/logs/{bucket}/{self.trace_id}/{self.service}/{timestamp}.json"

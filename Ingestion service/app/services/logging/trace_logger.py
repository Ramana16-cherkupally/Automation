import logging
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

    def __init__(self, service: str = "ingestion-service", environment: str = "dev", invocation_id: Optional[str] = None):
        self.provisional_trace_id: str = str(uuid.uuid4())
        self.trace_id: str = self.provisional_trace_id
        self.trace_id_reused: bool = False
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
        if data is not None:
            entry["data"] = data
        if api_call is not None:
            entry["api_call"] = api_call
        self._logs.append(entry)

        # Emit to terminal via standard Python logger
        py_level = _LEVEL_MAP.get(level, logging.INFO)
        extra = f" | data={data}" if data else ""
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

    def set_trace_id(self, trace_id: str) -> None:
        """Swap provisional trace ID with an existing one."""
        self.trace_id = trace_id
        self.trace_id_reused = True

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
                "provisional_trace_id": self.provisional_trace_id,
                "trace_id_reused": self.trace_id_reused,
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
        """Generate the S3 object key for this log file."""
        timestamp = (self.ended_at or datetime.now(timezone.utc)).strftime("%Y%m%dT%H%M%S%f")[:-3] + "Z"
        return f"{self.environment}/logs/{self.trace_id}/ingestion-service/{timestamp}.json"

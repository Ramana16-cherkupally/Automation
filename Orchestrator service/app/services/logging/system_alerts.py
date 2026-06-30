"""Hard-failure email alerts.

Fires an SES email when a service catches an uncaught exception
(`PROCESSING_FAILURE`) or fails to parse an inbound envelope
(`PARSE_FAILURE`). Soft / triage outcomes (CLASSIFICATION_FAILURE,
FLIGHT_OPTIONS_FAILED, etc.) use the separate triage path.

Best-effort: every SES error is swallowed and logged so a notification
hiccup never re-queues the SQS message that just failed.
"""
from __future__ import annotations

import html as html_lib
import logging
import traceback as tb_mod
from typing import List

from app.config import settings
from app.services.aws.ses_client import send_triage_email
from app.services.logging.trace_logger import TraceLogger

logger = logging.getLogger(__name__)


def _console_url(bucket: str, key: str, region: str) -> str:
    # The S3 web console object viewer URL — clickable from any browser that
    # has AWS console access. Region must match the bucket's region.
    return (
        f"https://{region}.console.aws.amazon.com/s3/object/{bucket}"
        f"?region={region}&prefix={key}"
    )


async def notify_system_failure(
    tl: TraceLogger,
    *,
    outcome: str,
    error: BaseException,
) -> None:
    """Send a hard-failure alert email to `ses_system_alert_recipients`.

    Call this from the same exception handler that calls `tl.finalize(...)`
    and `flush_logs_to_s3(tl)`. The S3 key is derived from `tl.s3_key()` so
    the link points at the same object the flusher uploads.
    """
    recipients: List[str] = [
        r.strip() for r in settings.ses_system_alert_recipients.split(",") if r.strip()
    ]
    if not recipients or not settings.ses_from_address:
        # No-op when alerting is disabled / misconfigured — never block the
        # caller's exception path.
        return

    bucket = settings.s3_audit_bucket_name
    key = tl.s3_key()
    s3_uri = f"s3://{bucket}/{key}"
    console_url = _console_url(bucket, key, settings.aws_region)

    error_type = type(error).__name__
    error_msg = str(error) or "(no message)"
    tb_text = "".join(tb_mod.format_exception(type(error), error, error.__traceback__))

    env = settings.environment
    subject = f"[{env}] {tl.service} {outcome}: {error_type}"

    text_body = (
        f"Service:      {tl.service}\n"
        f"Environment:  {env}\n"
        f"Outcome:      {outcome}\n"
        f"Trace ID:     {tl.trace_id}\n"
        f"Ticket ID:    {tl.ticket_id or '(none)'}\n"
        f"\n"
        f"Error:\n"
        f"  {error_type}: {error_msg}\n"
        f"\n"
        f"S3 log:\n"
        f"  {s3_uri}\n"
        f"  {console_url}\n"
        f"\n"
        f"Traceback:\n"
        f"{tb_text}"
    )

    safe_tb = html_lib.escape(tb_text)
    safe_console = html_lib.escape(console_url, quote=True)
    html_body = (
        "<p><strong>A system failure was caught and re-raised.</strong></p>"
        "<table style='border-collapse:collapse;font-family:sans-serif;font-size:13px;'>"
        f"<tr><td><strong>Service</strong></td><td>{html_lib.escape(tl.service)}</td></tr>"
        f"<tr><td><strong>Environment</strong></td><td>{html_lib.escape(env)}</td></tr>"
        f"<tr><td><strong>Outcome</strong></td><td>{html_lib.escape(outcome)}</td></tr>"
        f"<tr><td><strong>Trace ID</strong></td><td><code>{html_lib.escape(tl.trace_id)}</code></td></tr>"
        f"<tr><td><strong>Ticket ID</strong></td><td>{html_lib.escape(tl.ticket_id or '(none)')}</td></tr>"
        f"<tr><td><strong>Error</strong></td>"
        f"<td><code>{html_lib.escape(error_type)}: {html_lib.escape(error_msg)}</code></td></tr>"
        f"</table>"
        f"<p><strong>S3 log:</strong><br>"
        f"<code>{html_lib.escape(s3_uri)}</code><br>"
        f'<a href="{safe_console}">Open in AWS console</a></p>'
        f"<p><strong>Traceback:</strong></p>"
        f"<pre style='background:#f6f8fa;padding:8px;border-radius:4px;"
        f"font-size:12px;overflow:auto;'>{safe_tb}</pre>"
    )

    try:
        message_id = await send_triage_email(
            to_addresses=recipients,
            subject=subject,
            body_text=text_body,
            body_html=html_body,
        )
        tl.info(
            step="SES_SYSTEM_ALERT",
            message="Sent system-failure alert email",
            data={"to": recipients, "outcome": outcome, "message_id": message_id},
        )
    except Exception as e:
        # The caller is already in an exception handler — never let SES errors
        # mask the original failure or block the re-raise.
        tl.warning(
            step="SES_SYSTEM_ALERT",
            message="Failed to send system-failure alert email",
            data={
                "to": recipients,
                "outcome": outcome,
                "error": f"{type(e).__name__}: {e}",
            },
        )
        logger.exception("Failed to send system-failure alert email")
